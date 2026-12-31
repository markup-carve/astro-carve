import {
  includeDependencies,
  lint,
  parseWithDiagnostics,
  render,
  renderView,
  renderWithDiagnostics,
  type Diagnostic,
  type DocumentNode,
  type ExtensionDefinition,
  type RenderOptions,
} from '@markup-carve/carve'
import { fileSystemResolver } from '@markup-carve/carve/node'
import { upgrade } from '@markup-carve/carve/upgrade'
import { readFileSync } from 'node:fs'
import { isAbsolute, dirname, relative, resolve as resolvePath } from 'node:path'
import { load as loadYaml } from 'js-yaml'
import { htmlText, localImages, imageImportPath } from './assets.js'
import { documentFrontmatter } from './frontmatter.js'
import { WikiIndex, wikilinksBundle, type CarveWikilinksOptions } from './wikilinks.js'
import type { CarveHighlightOptions } from './highlight.js'

/**
 * Carve frontmatter as Carve exposes it: the verbatim text between the
 * frontmatter fences plus the declared format token (default `yaml`).
 * Carve itself does not interpret it - the application decides.
 */
export interface CarveFrontmatter {
  format: string
  content: string
}

export interface CarveTransformOptions {
  /** Which module ids count as Carve. Default: `*.crv`. */
  include?: RegExp
  /**
   * Options forwarded to the Carve 0.2 renderer, including `extensions`,
   * `renderers`, `headingIds`, `rawHtml`, and `urlPolicy`.
   */
  render?: Omit<RenderOptions, 'includes'>
  /**
   * Parse YAML frontmatter into an object that the
   * emitted module exports as `frontmatterData`. Default `true`.
   * The raw frontmatter (`{ format, content }`) is always exported too,
   * including frontmatter in formats other than YAML.
   */
  parseFrontmatter?: boolean
  /** Resolve includes for file-backed modules. Default `true`. */
  includes?: boolean
  /** Include containment root. Defaults to Astro's Vite project root. */
  includeRoot?: string
  /**
   * Run the carve-js linter and report its findings as warnings. Default
   * `false`. `platforms` adds host-specific rules such as `github`.
   */
  lint?: boolean | CarveLintOptions
  /**
   * Run the Carve 0.1 to 0.2 upgrade on each document and report each row of
   * its report as a warning. The file still renders as written.
   * Default `false`.
   */
  upgradeHints?: boolean
  /** Link `:wiki[Page]` targets, resolved against content collections. Default `false`. */
  wikilinks?: boolean | CarveWikilinksOptions
  /**
   * Highlight fenced code with Shiki and the Carve grammar from carve-grammars.
   * `true` uses Astro's `markdown.shikiConfig`. Default `false`.
   */
  highlight?: boolean | CarveHighlightOptions
}

export interface CarveLintOptions {
  /** Host-specific rules, such as `github`. */
  platforms?: ('github')[]
  /** Also report advisory `Hint` findings, such as an inline attribute that attaches to nothing. */
  hints?: boolean
  /** Turn a rule `on` or `off` by its id, such as `{ 'non-descriptive-link-text': 'on' }`. */
  rules?: Readonly<Record<string, 'on' | 'off'>>
  /** Opt-in rules to run in addition to the defaults; same as setting each to `on` in `rules`. */
  enabledRules?: readonly string[]
}


function lintRules(options: CarveLintOptions): Record<string, 'on' | 'off'> {
  return Object.fromEntries([
    ...Object.entries(options.rules ?? {}),
    ...(options.enabledRules ?? []).map(rule => [rule, 'on'] as const),
  ])
}

export interface CarveTransformResult {
  html: string
  source: string
  frontmatter: CarveFrontmatter | null
  frontmatterData: Record<string, unknown>
  dependencies: string[]
  warnings: string[]
  headings: { depth: number; slug: string; text: string }[]
}

export const DEFAULT_INCLUDE = /\.crv$/

/**
 * Minimal, dependency-free `key: value` frontmatter reader. It handles the
 * flat scalar case (strings, numbers, booleans) that page metadata such as
 * `title`, `layout`, and `draft` typically use. Anything more structured is
 * left to the consumer via the raw `frontmatter` export. This deliberately
 * avoids pulling a YAML dependency into the integration.
 */
export function parseSimpleFrontmatter(content: string): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf(':')
    if (idx === -1) continue
    const key = line.slice(0, idx).trim()
    if (!key) continue
    let value: string = line.slice(idx + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      data[key] = value.slice(1, -1)
      continue
    }
    if (value === 'true' || value === 'false') {
      data[key] = value === 'true'
      continue
    }
    if (value !== '' && !Number.isNaN(Number(value))) {
      data[key] = Number(value)
      continue
    }
    data[key] = value
  }
  return data
}

/** `error` with the document's path in front, unless its message already has it. */
export function errorWithFile(file: string, error: unknown): unknown {
  const message = String(error)
  return message.includes(file) ? error : new Error(`${file}: ${message}`, { cause: error })
}

/** Parse YAML metadata while keeping non-YAML import behavior compatible. */
export function parseFrontmatterData(frontmatter: CarveFrontmatter): Record<string, unknown> {
  if (frontmatter.format !== 'yaml') return parseSimpleFrontmatter(frontmatter.content)
  const parsed: unknown = loadYaml(frontmatter.content)
  if (parsed === undefined || parsed === null) return {}
  if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed instanceof Date || parsed instanceof Uint8Array) throw new TypeError('Carve frontmatter must be a mapping')
  return parsed as Record<string, unknown>
}

function metadataModule(data: Record<string, unknown>): string[] {
  // JSON.parse keeps keys such as __proto__ as data. Restore the YAML values JSON
  // cannot hold after serialization so layouts receive the same values as collection schemas.
  const serialized = JSON.stringify(data)
  const lines = [`export const frontmatterData = JSON.parse(${JSON.stringify(serialized)});`]
  const visit = (value: unknown, path: string): void => {
    if (value instanceof Date) lines.push(`${path} = new Date(${JSON.stringify(value.toISOString())});`)
    else if (value instanceof Uint8Array) lines.push(`${path} = Uint8Array.from([${value.join(',')}]);`)
    else if (typeof value === 'number' && !Number.isFinite(value)) lines.push(`${path} = ${value};`)
    else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, `${path}[${JSON.stringify(key)}]`)
    }
  }
  visit(data, 'frontmatterData')
  return lines
}

const INCLUDE_BYTES = 8388608

/** Drops the byte-order mark of included files, which the engine counts in a section but not in a whole file. */
function markless(resolve: ReturnType<typeof fileSystemResolver>): ReturnType<typeof fileSystemResolver> {
  return request => {
    const answer = resolve(request)
    if (!('text' in answer)) return answer
    const { text } = answer
    // The engine refuses a text over its cap by this length.
    if (Buffer.byteLength(text) > INCLUDE_BYTES) return answer
    if (typeof text === 'string') return { ...answer, text: text.replace(/^\uFEFF/, '') }
    return text[0] === 0xef && text[1] === 0xbb && text[2] === 0xbf ? { ...answer, text: text.subarray(3) } : answer
  }
}

interface SourcePositions {
  lines: Uint32Array
  columns: Uint32Array
}

/** The line and column at each UTF-8 byte offset of `text`, both from 1. Columns count code points; a byte-order mark takes none. */
function sourcePositions(text: string): SourcePositions {
  const bytes = Buffer.from(text)
  const marked = text.startsWith('\uFEFF')
  const lines = new Uint32Array(bytes.length + 1)
  const columns = new Uint32Array(bytes.length + 1)
  let line = 1
  let column = 1
  lines[0] = line
  columns[0] = column
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at]!
    if (byte === 0x0a) {
      line++
      column = 1
    } else if ((byte & 0xc0) !== 0x80 && !(at === 0 && marked)) column++
    lines[at + 1] = line
    columns[at + 1] = column
  }
  return { lines, columns }
}

/** Render a 0.2 diagnostic with its UTF-8 byte range as an author-facing location. `positions` holds each file once. */
function diagnosticMessage(diagnostic: Diagnostic, source: string, positions: Map<string | undefined, SourcePositions>, sourcePath?: string, includeRoot?: string): string {
  if (!diagnostic.range) return `${diagnostic.message} [${diagnostic.code}]`
  const diagnosticPath = diagnostic.file && includeRoot ? resolvePath(includeRoot, diagnostic.file) : undefined
  let known = positions.get(diagnosticPath)
  if (!known) {
    known = sourcePositions(diagnosticPath ? readFileSync(diagnosticPath, 'utf8').replace(/^\uFEFF/, '') : source)
    positions.set(diagnosticPath, known)
  }
  const offset = Math.min(diagnostic.range.startOffset, known.lines.length - 1)
  const line = known.lines[offset]
  const column = known.columns[offset]
  const file = diagnosticPath && diagnosticPath !== sourcePath ? ` of ${diagnosticPath}` : ''
  return `${diagnostic.message} [${diagnostic.code}] (line ${line}, column ${column}${file})`
}

/** One warning per distinct record of the 0.1 to 0.2 upgrade. */
function upgradeHints(source: string, wikilinks: boolean): string[] {
  // A 0.1 host with wikilinks on read `[[Page]]`; the upgrade only respells it when told so.
  const result = upgrade(source, wikilinks ? { registeredExtensions: ['wikilinks'] } : undefined)
  // Report rows can come with an unchanged source; `summary` rows are the self-check's own bookkeeping.
  return [...new Set(result.records.filter(record => record.class !== 'summary').map(record =>
    `Carve 0.1 source: ${record.message} [${record.entry}]${record.line > 0 ? ` (line ${record.line})` : ''}`))]
}

type TreeNode = Record<string, unknown>
type ReferenceText = (node: TreeNode) => string

/** Whether a node shows a footnote marker, which is no part of a heading's text. */
function isNote(node: TreeNode): boolean {
  return node.type === 'inline_footnote' || (node.type === 'footnote_ref' && node.number !== undefined)
}

/** Whether the page text of a node depends on the rest of the document: a cross-reference, or a reference without a target. */
function isReference(node: TreeNode): boolean {
  if (node.type === 'xref' || (node.type === 'footnote_ref' && !isNote(node))) return true
  return (node.type === 'link' || node.type === 'image') && node.key !== undefined && (node.type === 'link' ? node.href : node.src) === undefined
}

/** The engine's budget for derived text (C2-H-201): past it the id stands for the text of a cross-reference. */
const REFERENCE_CHARACTERS = 1_000_000

/** The text the engine writes for the references of headings, from one more render of the parsed document. */
function referenceTexts(document: DocumentNode, nodes: readonly TreeNode[], options: RenderOptions): ReferenceText {
  const plain = (key: string, value: unknown): unknown => {
    // Nodes of a rendered view name their origin, which a tree may not hold.
    if (key === 'origin' || key === 'pos') return undefined
    // Out of its included file, a note would lose its definition.
    return key === 'children' && Array.isArray(value) ? value.filter(child => !isNote(child as TreeNode)) : value
  }
  const spelled = new Map(nodes.map(node => [node, JSON.stringify(node, plain)]))
  const distinct = [...new Set(spelled.values())]
  const nonce = `astrocarveref${Math.random().toString(36).slice(2)}n`
  const mark = { type: 'text', value: `${nonce}z` }
  const paragraph = { type: 'paragraph', children: [mark, ...distinct.flatMap(node => [JSON.parse(node) as TreeNode, mark])] } as unknown as DocumentNode['children'][number]
  // Ahead of the body, which could use up the budget. Frontmatter has to stay first.
  const at = document.children[0]?.type === 'frontmatter' ? 1 : 0
  const tree: DocumentNode = { ...document, children: [...document.children.slice(0, at), paragraph, ...document.children.slice(at)] }
  const { html } = renderWithDiagnostics(tree, { ...options, codeBlockRenderer: undefined, strictLosses: false })
  const parts = html.split(mark.value)
  const texts = new Map(distinct.map((node, i) => [node, htmlText(parts[i + 1] ?? '')]))
  let left = REFERENCE_CHARACTERS
  return node => {
    const source = spelled.get(node) ?? ''
    const text = texts.get(source) ?? ''
    // A label costs only what references in it add to its own source.
    const cost = node.type === 'xref' ? text.length : Math.max(0, text.length - source.length)
    if (cost > left) return String(node.key)
    left -= cost
    return text
  }
}

/** Text used by Astro's heading metadata. The engine supplies the resolved id. */
function headingText(nodes: readonly unknown[], options: RenderOptions, reference: ReferenceText): string {
  const symbols = options.symbols ?? {}
  let out = ''
  for (const value of nodes) {
    if (!value || typeof value !== 'object') continue
    const node = value as Record<string, unknown>
    if (isReference(node)) out += reference(node)
    else if (node.type === 'text' || node.type === 'code' || node.type === 'math' || node.type === 'literal_inline') out += String(node.value ?? '')
    else if (node.type === 'soft_break' || node.type === 'hard_break') out += ' '
    else if (node.type === 'smart_punctuation') out += String((options.smartTypography === false ? node.source : node.glyph) ?? node.source ?? '')
    else if (node.type === 'image') out += String(node.alt ?? '')
    else if (node.type === 'autolink') out += String(node.text ?? node.href ?? '')
    else if (node.type === 'mention') out += `@${String(node.target ?? '')}`
    else if (node.type === 'tag') out += `#${String(node.name ?? '')}`
    else if (node.type === 'symbol') out += Object.hasOwn(symbols, String(node.name)) ? symbols[String(node.name)] : `:${String(node.name)}:`
    else if (node.type === 'abbreviation') out += String(node.key ?? '')
    else if (node.type === 'non_breaking_space') out += '\u00a0'
    else if (Array.isArray(node.children) && !isNote(node)) {
      // An extension such as a wiki link can hold its text only as the fallback.
      const content = node.type === 'inline_extension' && node.children.length === 0 && Array.isArray(node.fallback) ? node.fallback : node.children
      const text = headingText(content, options, reference)
      const link = node.source as { form?: string; body?: string } | undefined
      // Without a label, a wiki link shows its page and not the fragment.
      const unlabeled = node.name === 'carve.wiki' && link?.form === 'inline' && !link.body?.includes('|')
      out += unlabeled ? text.split('#', 1)[0]!.trim() || text : text
    }
  }
  return out
}

/** The headings of a tree before the heading shift, with the ids that the page gives them. `parsed` is the tree a view was made from. */
function headingsOf(document: DocumentNode, options: RenderOptions, parsed = document): CarveTransformResult['headings'] {
  // A profile that does not allow headings writes every one as text.
  if (options.profile && !render('= A', { profile: options.profile }).includes('<h1')) return []
  const found: TreeNode[] = []
  const visit = (nodes: readonly unknown[]): void => {
    for (const value of nodes) {
      if (!value || typeof value !== 'object') continue
      const node = value as TreeNode
      if (node.type === 'heading') found.push(node)
      if (Array.isArray(node.children)) visit(node.children)
    }
  }
  visit(document.children)
  const text = (heading: TreeNode, reference: ReferenceText): string =>
    headingText(Array.isArray(heading.children) ? heading.children : [], options, reference)
  const references: TreeNode[] = []
  const texts = found.map(heading => text(heading, node => { references.push(node); return '' }))
  const shown = references.length > 0 ? referenceTexts(parsed, references, options) : undefined
  return found.map((heading, i) => {
    const id = String((heading.attrs as { id?: string } | undefined)?.id ?? heading.generatedId ?? '')
    return {
      depth: Number(heading.level) + (options.headingShift ?? 0),
      slug: id && (options.idPrefix ?? '') + id,
      text: shown ? text(heading, shown) : texts[i]!,
    }
  })
}

/**
 * Convert one Carve 0.2 tree into the values shared by Astro pages, imports and collections. Pure and
 * synchronous so it can be unit tested directly without a Vite pipeline.
 */
export function renderCarve(
  source: string,
  options: CarveTransformOptions = {},
  sourcePath?: string,
  defaultIncludeRoot?: string,
  wikiIndex?: WikiIndex,
  extraExtensions: ExtensionDefinition[] = [],
  codeBlockRenderer?: RenderOptions['codeBlockRenderer'],
): CarveTransformResult {
  const renderOpts = options.render ?? {}
  const extensions = [...(renderOpts.extensions ?? []), ...extraExtensions]
  let renderers = renderOpts.renderers
  const wikiWarnings = new Set<string>()
  const wiki = options.wikilinks === true ? {} : options.wikilinks || undefined
  if (wiki) {
    const index = wiki.collections?.length
      ? wikiIndex ?? new WikiIndex(wiki.collections, defaultIncludeRoot ?? (sourcePath ? dirname(resolvePath(sourcePath)) : process.cwd()))
      : undefined
    const bundle = wikilinksBundle(wiki, index, message => wikiWarnings.add(message))
    extensions.push(...bundle.extensions)
    renderers = { ...renderers, ...bundle.renderers }
  }
  const documentPath = sourcePath ? resolvePath(sourcePath) : undefined
  const includeRoot = options.includeRoot ?? defaultIncludeRoot ?? (documentPath ? dirname(documentPath) : undefined)
  if (includeRoot !== undefined && !isAbsolute(includeRoot)) throw new Error('Carve includeRoot must be an absolute path')
  const includes = documentPath && (options.includes ?? true) && includeRoot
    ? { resolver: markless(fileSystemResolver(includeRoot)), file: relative(includeRoot, documentPath).split('\\').join('/') }
    : undefined
  const parsed = parseWithDiagnostics(source, { extensions, headingIds: renderOpts.headingIds, includes })
  const rendered = renderWithDiagnostics(parsed.tree, {
    ...renderOpts, extensions, renderers, ...(codeBlockRenderer ? { codeBlockRenderer } : {}),
  })
  // Only snippets make the rendered view differ from the parsed tree, and each use or include starts with these
  // braces. The view already has the shifted levels.
  const headings = source.includes('{{')
    ? headingsOf(renderView(parsed.tree, { ...renderOpts, extensions, renderers }), { ...renderOpts, extensions, renderers, headingShift: 0 }, parsed.tree)
    : headingsOf(parsed.tree, { ...renderOpts, extensions, renderers })
  const lintOptions = options.lint === true ? {} : options.lint || undefined
  const lintDiagnostics = lintOptions
    ? lint(source, { extensions, headingIds: renderOpts.headingIds, includes, platforms: lintOptions.platforms,
        rules: lintRules(lintOptions) })
        .filter(diagnostic => lintOptions.hints || diagnostic.severity !== 'hint')
    : []
  const frontmatterNode = documentFrontmatter(parsed.tree.children)
  const frontmatter: CarveFrontmatter | null = frontmatterNode?.type === 'frontmatter'
    ? { format: frontmatterNode.format, content: frontmatterNode.value }
    : null
  const parseFm = options.parseFrontmatter ?? true
  const frontmatterData = parseFm && frontmatter ? parseFrontmatterData(frontmatter) : {}
  const diagnostics = [...parsed.diagnostics, ...rendered.diagnostics.filter(diagnostic => diagnostic.channel === 'render-loss')]
  const positions = new Map<string | undefined, SourcePositions>()
  const message = (diagnostic: Diagnostic): string => diagnosticMessage(diagnostic, source, positions, documentPath, includeRoot)
  const found = diagnostics.map(message)
  const seen = new Set(found)
  // The linter repeats what the parser found.
  const linted = lintDiagnostics.map(message).filter(text => !seen.has(text))
  const warningMessages = [...found, ...linted, ...wikiWarnings]
  if (options.upgradeHints) warningMessages.push(...upgradeHints(source, Boolean(wiki)))
  const suppressed = parsed.suppressedDiagnostics + rendered.suppressedDiagnostics
  if (suppressed) warningMessages.push(`${suppressed} more diagnostics were not reported`)
  const dependencies = includeDependencies(parsed.tree).flatMap(dependency => {
    if (!includes || !includeRoot) return []
    const candidate = dependency.file
      ? resolvePath(includeRoot, dependency.file)
      : resolvePath(includeRoot, dirname(dependency.from ?? relative(includeRoot, documentPath!)), dependency.path)
    const inside = relative(includeRoot, candidate)
    return inside === '..' || inside.startsWith('../') || isAbsolute(inside) ? [] : [candidate]
  })
  return {
    html: rendered.html,
    source,
    frontmatter,
    frontmatterData,
    headings,
    dependencies,
    warnings: warningMessages,
  }
}

/** The import of a local image as a URL, without query flags that ask Vite for another module kind. */
function assetImport(authored: string): string {
  const src = authored.replace(/^([^?#]*)\?([^#]*)/, (_, path: string, query: string) => {
    const kept = query.split('&').filter(flag => !/^(?:raw|worker|sharedworker)$/.test(flag)).join('&')
    return kept ? `${path}?${kept}` : path
  })
  return (src.startsWith('.') ? '' : './') + imageImportPath(src) + (src.includes('?') ? '&url' : '?url')
}

/**
 * Build the JavaScript module source that a Carve file compiles to. The
 * module exports the rendered `html`, the raw `source`, the raw
 * `frontmatter`, and the parsed `frontmatterData`, with `html` as the
 * default export so `import html from './doc.crv'` works.
 */
export function emitModule(result: CarveTransformResult, bundleAssets = false, defaultExport = true): string {
  const images = bundleAssets ? localImages(result.html) : []
  const imports = images.map((image, i) => `import $$asset${i} from ${JSON.stringify(assetImport(image.src))};`)
  const parts: string[] = []
  let cursor = 0
  images.forEach((image, i) => {
    parts.push(JSON.stringify(result.html.slice(cursor, image.start)))
    parts.push(`${JSON.stringify('src="')} + $$asset${i}.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + ${JSON.stringify('"')}`)
    cursor = image.end
  })
  parts.push(JSON.stringify(result.html.slice(cursor)))
  const expression = parts.join(' + ')
  return [
    ...imports,
    `export const source = ${JSON.stringify(result.source)};`,
    `export const html = ${expression};`,
    `export const frontmatter = ${JSON.stringify(result.frontmatter)};`,
    ...metadataModule(result.frontmatterData),
    ...(defaultExport ? ['export default html;'] : []),
    '',
  ].join('\n')
}

/** Emit an Astro component while retaining the named document exports. */
export function emitPageModule(result: CarveTransformResult): string {
  const layout = result.frontmatterData.layout
  if (layout !== undefined && typeof layout !== 'string') throw new TypeError('Carve page layout must be a string')
  return [
    'import { createComponent, render, renderComponent, unescapeHTML } from "astro/runtime/server/index.js";',
    ...(typeof layout === 'string' ? [`import Layout from ${JSON.stringify(layout)};`] : []),
    emitModule(result, true, false),
    'const Content = createComponent(($$result, $$props, $$slots) => {',
    typeof layout === 'string'
      ? 'return render`${renderComponent($$result, "Layout", Layout, { ...frontmatterData, frontmatter: frontmatterData }, { default: () => render`${unescapeHTML(html)}` })}`;'
      : 'return render`${unescapeHTML(html)}`;',
    '});',
    'export default Content;',
    '',
  ].join('\n')
}

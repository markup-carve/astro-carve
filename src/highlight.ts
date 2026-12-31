import type { RenderOptions } from '@markup-carve/carve'
import { parseFragment } from 'parse5'
import type {
  BundledLanguage,
  BundledTheme,
  Highlighter,
  LanguageRegistration,
  ShikiTransformer,
  ThemeRegistration,
} from 'shiki'
import { lineOptionsTransformer } from './line-options.js'

/** The fields of Astro's `markdown.shikiConfig` that apply to Carve fences. */
export interface CarveHighlightOptions {
  theme?: BundledTheme | ThemeRegistration
  themes?: Record<string, BundledTheme | ThemeRegistration>
  defaultColor?: string | false
  langs?: (BundledLanguage | LanguageRegistration)[]
  langAlias?: Record<string, string>
  transformers?: ShikiTransformer[]
  wrap?: boolean | null
}

type CodeBlock = Parameters<NonNullable<RenderOptions['codeBlockRenderer']>>[0]
type Attrs = CodeBlock['attrs']

interface PendingBlock {
  lang: string
  code: string
  attrs?: Attrs
  /** The engine's own HTML for the block; its `<pre>` attributes are the ones that reach the page. */
  defaultHtml?: string
}

/** A loaded Shiki instance plus the Carve grammar and theme extras from carve-grammars. */
export interface CarveHighlighter {
  /** True when a fence word names a grammar this highlighter can load. */
  accepts(lang: string): boolean
  highlight(block: PendingBlock): Promise<string>
}

// Astro's default when `shikiConfig.theme` is unset.
const DEFAULT_THEME = 'github-dark'

interface GrammarsShiki {
  carveGrammar: LanguageRegistration
  carveCsvGrammar: LanguageRegistration
  carveTsvGrammar: LanguageRegistration
  carveStylingTransformer: ShikiTransformer
  carveLightExtras: unknown[]
  carveDarkExtras: unknown[]
  extendTheme(theme: ThemeRegistration, extras: unknown[]): ThemeRegistration
}

let modules: Promise<[typeof import('shiki'), GrammarsShiki]> | undefined

/**
 * Imports Shiki only for a site that highlights. `carveLoader` starts this while Astro evaluates the
 * content config: Astro 5 closes the module runner before it calls `load`, and an import then fails.
 */
export function loadHighlightModules(): Promise<[typeof import('shiki'), GrammarsShiki]> {
  if (!modules) {
    // Untyped entry in carve-grammars; the cast keeps the contract in one place.
    modules = Promise.all([import('shiki'), import('@markup-carve/carve-grammars/shiki' as string) as Promise<GrammarsShiki>])
    // Whoever highlights awaits the promise and gets the error; an early start must not crash the process.
    modules.catch(() => {})
  }
  return modules
}

/** Build the highlighter once per plugin or loader; Shiki loads grammars on demand. */
export async function createCarveHighlighter(options: CarveHighlightOptions = {}): Promise<CarveHighlighter> {
  const [shiki, grammars] = await loadHighlightModules()
  const resolveTheme = async (theme: BundledTheme | ThemeRegistration): Promise<ThemeRegistration> => {
    const base = typeof theme === 'string' ? (await shiki.bundledThemes[theme]()).default as ThemeRegistration : theme
    return grammars.extendTheme(base, base.type === 'light' ? grammars.carveLightExtras : grammars.carveDarkExtras)
  }
  // Astro fills `themes` with `{}` when only `theme` is set.
  const themes = options.themes && Object.keys(options.themes).length > 0
    ? Object.fromEntries(await Promise.all(Object.entries(options.themes).map(async ([key, t]) => [key, await resolveTheme(t)] as const)))
    : undefined
  const theme = themes ? undefined : await resolveTheme(options.theme ?? DEFAULT_THEME)
  const highlighter: Highlighter = await shiki.createHighlighter({
    themes: themes ? Object.values(themes) : [theme!],
    // The Carve grammar highlights CSV and TSV fence bodies with these.
    langs: [grammars.carveGrammar, grammars.carveCsvGrammar, grammars.carveTsvGrammar, ...(options.langs ?? [])],
    langAlias: options.langAlias,
  })
  const carveNames = new Set([grammars.carveGrammar.name, ...(grammars.carveGrammar.aliases ?? [])])
  const aliases = options.langAlias ?? {}
  const resolveLang = (lang: string): string => Object.hasOwn(aliases, lang) ? aliases[lang]! : lang
  const loaded = (lang: string): boolean => highlighter.getLoadedLanguages().includes(lang)

  return {
    accepts(lang) {
      const name = resolveLang(lang)
      return loaded(name) || Object.hasOwn(shiki.bundledLanguages, name)
    },
    async highlight(block) {
      const lang = resolveLang(block.lang)
      if (!loaded(lang)) await highlighter.loadLanguage(lang as BundledLanguage)
      const preAttributes: ShikiTransformer = {
        name: 'astro-carve:attributes',
        pre(node) {
          // Shiki transformers may use either spelling; keeping both would write the attribute twice.
          delete node.properties['data-language']
          node.properties.dataLanguage = block.lang
          for (const { name, value } of preAttributesOf(block.defaultHtml)) {
            if (name === 'class') this.addClassToHast(node, value)
            else if (name === 'style') node.properties.style = [node.properties.style, value].filter(Boolean).join(';')
            // An empty string would drop a boolean attribute such as `hidden`.
            else node.properties[name === 'data-language' ? 'dataLanguage' : name] = value === '' ? true : value
          }
          if (options.wrap === true) node.properties.style = `${node.properties.style ?? ''};overflow-x:auto;white-space:pre-wrap;word-wrap:break-word`
          else if (options.wrap === false) node.properties.style = `${node.properties.style ?? ''};overflow-x:auto`
        },
      }
      return highlighter.codeToHtml(block.code.replace(/\n$/, ''), {
        lang,
        // The first line can compile a grammar and exceed Shiki's 500 ms default.
        tokenizeTimeLimit: 10_000,
        ...(themes ? { themes, defaultColor: options.defaultColor } : { theme: theme!.name! }),
        transformers: [
          // Scope explanations are costly, so only Carve fences pay for them.
          ...(carveNames.has(lang) ? [grammars.carveStylingTransformer] : []),
          ...(options.transformers ?? []),
          lineOptionsTransformer(block.attrs),
          preAttributes,
        ],
      })
    },
  }
}

/**
 * The attributes the engine wrote on its own `<pre>`. They went through its
 * attribute filter, URL policy and ID prefix; the ones in the tree did not.
 */
function preAttributesOf(html = ''): { name: string; value: string }[] {
  const [pre] = parseFragment(html).childNodes
  return pre && 'tagName' in pre && pre.tagName === 'pre' ? pre.attrs : []
}

const cache = new WeakMap<object, Promise<CarveHighlighter>>()
// Shared so every `highlight: true` render without Astro config hits the cache.
const DEFAULTS: CarveHighlightOptions = {}

/** One highlighter per options object, or none when highlighting is off. */
export function highlighterFor(option: boolean | CarveHighlightOptions | undefined, fallback: CarveHighlightOptions = DEFAULTS): Promise<CarveHighlighter> | undefined {
  if (!option) return undefined
  const config = option === true ? fallback : option
  let highlighter = cache.get(config)
  if (!highlighter) cache.set(config, highlighter = createCarveHighlighter(config))
  return highlighter
}

/**
 * Highlight through the engine's `codeBlockRenderer` (C2-H-206): accepted fences
 * render as a marker, and `apply` swaps in Shiki's HTML once it is ready.
 */
export function codeCollector(
  highlighter: CarveHighlighter,
  fallback?: RenderOptions['codeBlockRenderer'],
): { codeBlockRenderer: NonNullable<RenderOptions['codeBlockRenderer']>; apply(html: string): Promise<string> } {
  const blocks: PendingBlock[] = []
  const nonce = Math.random().toString(36).slice(2)
  const marker = (i: number | string): string => `<!--astro-carve-shiki:${nonce}:${i}-->`
  const markers = new RegExp(marker('([0-9]+)'), 'g')
  return {
    codeBlockRenderer(node, defaultHtml) {
      if (!node.syntax || !highlighter.accepts(node.syntax)) return fallback?.(node, defaultHtml)
      blocks.push({ lang: node.syntax, code: node.value, attrs: node.attrs, defaultHtml })
      return marker(blocks.length - 1)
    },
    async apply(html) {
      const rendered = await Promise.all(blocks.map(block => highlighter.highlight(block)))
      return html.replace(markers, (_, i: string) => rendered[Number(i)]!)
    },
  }
}

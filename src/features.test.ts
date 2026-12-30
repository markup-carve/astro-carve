import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LoaderContext } from 'astro/loaders'
import type { Plugin } from 'vite'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { carveLoader } from './loader.js'
import { renderCarve } from './transform.js'
import { carveVitePlugin } from './vite-plugin.js'

const roots: string[] = []
function site(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'astro-carve-features-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function hook<T extends (...args: never[]) => unknown>(plugin: Plugin, name: 'transform' | 'configResolved' | 'watchChange'): T {
  const h = plugin[name] as unknown
  return (typeof h === 'function' ? h : (h as { handler: T }).handler) as T
}

describe('@region includes', () => {
  test('splice only the named region of the included file', () => {
    const root = site({ 'shared.crv': 'Before.\n\n%% #region intro\nInside the region.\n%% #endregion\n\nAfter.\n' })
    const { html, warnings } = renderCarve('{{ shared.crv @region:intro }}', {}, join(root, 'page.crv'), root)
    expect(html).toContain('Inside the region.')
    expect(html).not.toContain('Before.')
    expect(html).not.toContain('After.')
    expect(warnings).toEqual([])
  })

  test('report a missing region instead of splicing the whole file', () => {
    const root = site({ 'shared.crv': 'Whole file.\n' })
    const { html, warnings } = renderCarve('{{ shared.crv @region:nope }}', {}, join(root, 'page.crv'), root)
    expect(html).not.toContain('Whole file.')
    expect(warnings.join('\n')).toMatch(/region nope/)
  })
})

describe('render losses', () => {
  test('name the included file a loss comes from', () => {
    const root = site({ 'child.crv': 'A [bad](javascript:x) link.\n' })
    const { warnings } = renderCarve('[top](javascript:y)\n\n{{ child.crv }}\n', {}, join(root, 'page.crv'), root)
    expect(warnings).toEqual([
      'Blanked a denied destination scheme [destination-denied] (line 1, column 1)',
      `Blanked a denied destination scheme [destination-denied] (line 1, column 3 of ${join(root, 'child.crv')})`,
    ])
  })
})

describe('CSV table includes', () => {
  test('select records with @rows and columns with @cols', () => {
    const root = site({ 'data.csv': 'a,b\n1,2\n3,4\n5,6\n' })
    const { html, warnings } = renderCarve('{table}\n{{ data.csv @code:csv @rows:3-4 @cols:"b" }}\n', {}, join(root, 'page.crv'), root)
    expect(html).toContain('<th scope="col">b</th>')
    expect(html).toContain('<tr><td>4</td></tr>\n    <tr><td>6</td></tr>')
    expect(html).not.toMatch(/<td>2<\/td>|>a</)
    expect(warnings).toEqual([])
  })
})

describe('lint', () => {
  test('encodes each file once for all of its warnings', () => {
    const source = '{{ part.crv }}\n\n' + '[x](#missing)\n\n'.repeat(20)
    const part = '[y](#gone)\n\n'.repeat(20)
    const root = site({ 'part.crv': part })
    const encode = vi.spyOn(Buffer, 'from')
    try {
      const { warnings } = renderCarve(source, { lint: true }, join(root, 'page.crv'), root)
      const encoded = encode.mock.calls.map(([text]) => text as unknown)
      expect(warnings).toHaveLength(40)
      expect(encoded.filter(text => text === source)).toHaveLength(1)
      expect(encoded.filter(text => text === part)).toHaveLength(1)
      expect(warnings.at(-1)).toContain('(line 41, column 1)')
      expect(warnings.some(text => text.endsWith(`(line 39, column 1 of ${join(root, 'part.crv')})`))).toBe(true)
    } finally {
      encode.mockRestore()
    }
  })

  test('counts columns in code points, also behind several warnings on one line', () => {
    const { warnings } = renderCarve('Ä\r\n\r\né 😀 [x](#a) 漢 [y](#b)\r\n', { lint: true })
    expect(warnings.map(text => text.slice(text.lastIndexOf('(')))).toEqual(['(line 3, column 5)', '(line 3, column 15)'])
  })

  test('counts no column for a byte-order mark', () => {
    const root = site({ 'part.crv': '\uFEFFé [x](#missing)\n' })
    const positions = (text: string) => renderCarve(text, { lint: true }, join(root, 'page.crv'), root).warnings.map(warning => /\(line \d+, column \d+/.exec(warning)?.[0])
    expect(positions('\uFEFFé [x](#missing)\n')).toEqual(['(line 1, column 3'])
    expect(positions('{{ part.crv }}\n')).toEqual(['(line 1, column 3'])
    writeFileSync(join(root, 'part.crv'), '\uFEFF= A\n\n[x](javascript:x)\n')
    expect(positions('{{ part.crv }}\n')).toEqual(['(line 3, column 1'])
    expect(positions('{{ part.crv#A }}\n')).toEqual(['(line 3, column 1'])
  })

  const source = '# A\n\n# A\n\nGo to [x](#nowhere). Fixes #12.\n'

  test('is off by default', () => {
    expect(renderCarve(source).warnings).toEqual([])
  })

  test('reports findings with rule id and position', () => {
    const { warnings } = renderCarve(source, { lint: true })
    expect(warnings.some(w => w.includes('duplicate-heading-id'))).toBe(false)
    expect(warnings.some(w => w.includes('[broken-fragment-link] (line 5, column 7)'))).toBe(true)
    expect(warnings.some(w => w.includes('platform-issue-reference'))).toBe(false)
  })

  test('adds platform rules on request', () => {
    const { warnings } = renderCarve(source, { lint: { platforms: ['github'] } })
    expect(warnings.some(w => w.includes('[platform-issue-reference]'))).toBe(true)
  })

  test('names the included file a finding comes from', () => {
    const root = site({ 'part.crv': 'See [x](#gone).\n' })
    const { warnings } = renderCarve('{{ part.crv }}\n', { lint: true }, join(root, 'page.crv'), root)
    expect(warnings.some(w => w.includes('[broken-fragment-link]') && w.includes('part.crv'))).toBe(true)
  })

  test('leaves hints out unless asked for', () => {
    const source = 'Text {.x} here.\n'
    expect(renderCarve(source, { lint: true }).warnings).toEqual([])
    expect(renderCarve(source, { lint: { hints: true } }).warnings).toEqual([
      'This attribute block is attached to nothing and renders as text. Glue it to a span, link or code span, or escape the brace. [unattached-inline-attribute] (line 1, column 6)',
    ])
  })

  test('runs opt-in rules named in enabledRules', () => {
    const source = 'See [here](https://example.com).\n'
    expect(renderCarve(source, { lint: true }).warnings).toEqual([])
    const { warnings } = renderCarve(source, { lint: { enabledRules: ['non-descriptive-link-text'] } })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/\[non-descriptive-link-text\] \(line 1, column 5\)$/)
  })

  test('turns rules on and off through the rules map', () => {
    const source = 'See [here](https://example.com) and [x](#gone).\n'
    const defaults = renderCarve(source, { lint: true }).warnings
    expect(defaults.some(w => w.includes('[broken-fragment-link]'))).toBe(true)
    expect(defaults.some(w => w.includes('[non-descriptive-link-text]'))).toBe(false)
    const { warnings } = renderCarve(source, { lint: { rules: { 'non-descriptive-link-text': 'on', 'broken-fragment-link': 'off' } } })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/\[non-descriptive-link-text\] \(line 1, column 5\)$/)
  })

  test('lets enabledRules turn on a rule the rules map leaves off', () => {
    const source = 'See [here](https://example.com).\n'
    const { warnings } = renderCarve(source, { lint: { rules: { 'non-descriptive-link-text': 'off' }, enabledRules: ['non-descriptive-link-text'] } })
    expect(warnings).toHaveLength(1)
  })

  test('refuses an unknown rule id', () => {
    expect(() => renderCarve('Text\n', { lint: { rules: { 'no-such-rule': 'on' } } })).toThrow('invalid rule no-such-rule')
  })

  test('reaches the Vite warnings channel', async () => {
    const root = site({})
    const plugin = carveVitePlugin({ lint: true })
    const warn = vi.fn()
    await hook<(this: unknown, s: string, id: string) => unknown>(plugin, 'transform').call({ warn, addWatchFile: vi.fn() }, '[x](#nowhere)\n', join(root, 'doc.crv'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[broken-fragment-link]'))
  })
})

describe('upgradeHints', () => {
  const source = 'Text\n# Heading\n\nSome _underline_ and _more_.\n'

  test('is off by default', () => {
    expect(renderCarve(source).warnings).toEqual([])
  })

  test('reports each upgrade row once and renders the source as written', () => {
    const { html, warnings } = renderCarve(source, { upgradeHints: true })
    expect(warnings).toEqual([
      'Carve 0.1 source: blank line put above a block that 0.2 reads as a lazy line directly under text [U-001] (line 2)',
      'Carve 0.1 source: bare underline put in braces [U-065] (line 4)',
    ])
    expect(html).toBe(renderCarve(source).html)
  })

  test('reports an upgrade row that needs a person even when nothing is rewritten', () => {
    expect(renderCarve('- a\n\n  b\n', { upgradeHints: true }).warnings).toEqual(['Carve 0.1 source: a loose list with one item is tight in 0.2, its first paragraph loses the paragraph element [U-021] (line 1)'])
  })

  test('stays quiet on a document the upgrade leaves unchanged', () => {
    expect(renderCarve('# Heading\n\nPlain text.\n', { upgradeHints: true }).warnings).toEqual([])
  })

  test('lint uses the configured heading ids and reports a finding once', () => {
    const lower = { lint: true, render: { headingIds: 'lower' as const } }
    expect(renderCarve('= Alpha\n\n[go](#alpha)', lower).warnings).toEqual([])
    expect(renderCarve('= Alpha\n\n[go](#Alpha)', lower).warnings).toEqual([expect.stringContaining('[broken-fragment-link]')])
    expect(renderCarve('{#a}\nx\n\n{#a}\ny', { lint: true }).warnings).toEqual([expect.stringContaining('[duplicate-id]')])
  })

  test('heading metadata follows the render options', () => {
    const headings = (source: string, options = {}) => renderCarve(source, options).headings
    expect(headings('= A', { render: { idPrefix: 'doc-', headingShift: 2 } })).toEqual([{ depth: 3, slug: 'doc-A', text: 'A' }])
    expect(headings('= A', { render: { idPrefix: 'doc-', headingIds: 'off' } })).toEqual([{ depth: 1, slug: '', text: 'A' }])
    expect(headings('= "A" -- b', { render: { smartTypography: false } })[0]!.text).toBe('"A" -- b')
    expect(headings('= "A" -- b')[0]!.text).toBe('“A” – b')
    expect(headings('= See :wiki[Page] :wiki[Page#x] :wiki[#x] :wiki[Page#x|C#]', { wikilinks: true })[0]!.text).toBe('See Page Page #x C#')
    expect(headings('= A :constructor: :x:', { render: { symbols: { x: 'X' } } })[0]!.text).toBe('A :constructor: X')
  })

  test('heading metadata shows references as the page does', () => {
    const texts = (source: string, options = {}) => renderCarve(source, options).headings.map(heading => heading.text)
    expect(texts('= See </#b> now\n\n{#b}\n== B *x* :a: </#c>\n\n{#c}\n== C')).toEqual(['See B x   now', 'B x :a: C', 'C'])
    expect(texts('= See </#f>\n\n{#f}\n![i](x.png)\n^ Figure #: Cap')).toEqual(['See Figure 1'])
    expect(texts('= See </#none> [x][no] [y][]')).toEqual(['See </#none> [x][no] [y][]'])
    expect(texts('= See </#b>\n\n{#b}\n== B :wiki[P]', { wikilinks: true })).toEqual(['See B ', 'B P'])
    expect(texts('= See </#f> [z </#f>](/u) [^1] [^no]\n\n{#f}\n![i](x.png)\n^ :fig:#: Cap\n\n[^1]: n', { render: { symbols: { fig: 'Figure' } } })).toEqual(['See Figure 1 z Figure 1  [^no]'])
    expect(texts('= See </#a> </#b>\n\n::: figure\n{#a}\n![i](x.png)\n^ L\n\n{#b}\n![j](y.png)\n^ R\n:::\n^ Figure #: Both')).toEqual(['See Figure 1a Figure 1b'])
    expect(texts('{$s}: snip </#b>\n\n= See {{ $s }}\n\n{#b}\n== B')).toEqual(['See snip B', 'B'])
    expect(texts('= See [x][no]{.x} ![i][no]')).toEqual(['See [x][no]{.x} ![i][no]'])
    expect(texts('= See [x[^1] ^[y]][no]\n\n[^1]: n')).toEqual(['See [x ][no]'])
    expect(texts('---\ntitle: T\n---\n\n= See </#b>\n\n{#b}\n== B')).toEqual(['See B', 'B'])
    expect(texts('= See </#none>', { render: { strictLosses: true } })).toEqual(['See </#none>'])
  })

  test('heading metadata drops the notes of an included file', () => {
    const root = site({ 'o.crv': '= C[^1] [w[^1]][no] </#b>\n\n[^1]: one\n\n{#b}\n== B' })
    expect(renderCarve('{{ o.crv }}', {}, join(root, 'm.crv'), root).headings.map(heading => heading.text)).toEqual(['C [w][no] B', 'B'])
  })

  test('references have a budget of their own in the metadata', () => {
    const target = `{#b}\n= ${'w '.repeat(5000)}\n\n`
    const body = renderCarve(`${target}= S </#b>\n\n${'</#b> '.repeat(150)}\n`)
    expect(body.headings[1]!.text.length).toBeGreaterThan(9_000)
    const many = renderCarve(`${target}= ${'</#b> '.repeat(500)}\n`).headings[1]!.text
    expect(many.length).toBeGreaterThan(900_000)
    expect(many.length).toBeLessThan(1_010_000)
    const labels = renderCarve(`${target}= ${'[</#b>][no] '.repeat(500)}\n`).headings[1]!.text
    expect(labels.length).toBeLessThan(1_100_000)
  })

  test('refuses an oversized include with a byte-order mark instead of cutting it', () => {
    const cap = 8388608
    const root = site({ 'big.crv': '\uFEFF%%%\n' + 'x'.repeat(cap - 15) + '\n%%%\n\nABC \u{1F600} lost\n' })
    const { html, warnings } = renderCarve('{{ big.crv }}\n', {}, join(root, 'page.crv'), root)
    expect(html).toContain('{{ big.crv }}')
    expect(warnings.join()).toContain('include-budget')
  })

  test('reading heading metadata renders no code block twice', () => {
    const codeBlockRenderer = vi.fn(() => undefined)
    renderCarve('= A\n\n{{ $missing }}\n\n``` js\n1\n```\n', {}, undefined, undefined, undefined, [], codeBlockRenderer)
    expect(codeBlockRenderer).toHaveBeenCalledTimes(1)
  })

  test('heading metadata is empty under a profile that writes headings as text', () => {
    const source = '= A\n\n> == B\n\n- c\n\n  == D'
    for (const profile of ['comment', 'minimal'] as const) {
      const { headings, html } = renderCarve(source, { render: { profile } })
      expect(html).not.toMatch(/<h\d/)
      expect(headings).toEqual([])
    }
    for (const profile of ['full', 'article'] as const) {
      expect(renderCarve(source, { render: { profile } }).headings.map(heading => heading.slug)).toEqual(['A', 'B', 'D'])
    }
  })

  test('heading metadata has the text and the ids of expanded snippets', () => {
    const source = '{$name}: Carve\n\n= About {{ $name }}\n\n== {{ $none }}'
    const { headings, html } = renderCarve(source, { render: { headingShift: 1, idPrefix: 'doc-' } })
    expect(headings).toEqual([
      { depth: 2, slug: 'doc-About-Carve', text: 'About Carve' },
      { depth: 3, slug: 'doc-none', text: '{{ $none }}' },
    ])
    for (const { slug } of headings) expect(html).toContain(`id="${slug}"`)
  })

  test('reports 0.1 wiki links when wikilinks is on', () => {
    const wiki = '[[Page]]\n'
    expect(renderCarve(wiki, { upgradeHints: true }).warnings).toEqual([])
    expect(renderCarve(wiki, { upgradeHints: true, wikilinks: true }).warnings).toEqual([
      expect.stringMatching(/^Carve 0\.1 source: The 0\.1 wikilinks extension read `\[\[Page\]\]`.*\[U-423\] \(line 1\)$/),
    ])
  })

  test('reaches the Vite warnings channel', async () => {
    const root = site({})
    const plugin = carveVitePlugin({ upgradeHints: true })
    const warn = vi.fn()
    await hook<(this: unknown, s: string, id: string) => unknown>(plugin, 'transform').call({ warn, addWatchFile: vi.fn() }, 'Some _underline_ text.\n', join(root, 'doc.crv'))
    expect(warn).toHaveBeenCalledWith('Carve 0.1 source: bare underline put in braces [U-065] (line 1)')
  })
})

// U-423, C2-X-057: the 0.1 `[[Page]]` spelling is `:wiki[Page]` in 0.2; the cases below use it.
describe('wiki links', () => {
  const docs = {
    'src/content/docs/getting-started.crv': '# Getting started\n',
    'src/content/docs/guides/tigers.crv': '# Tigers\n',
    'src/content/docs/renamed.crv': '---\nslug: custom-slug\n---\n\n# Renamed\n',
    'src/content/docs/a/dup.crv': 'A\n',
    'src/content/docs/b/dup.crv': 'B\n',
  }
  const options = (root: string) => ({ wikilinks: { collections: [{ base: join(root, 'src/content/docs'), url: '/docs/{id}/' }] } })

  // C2-X-057: without the matcher, the target keeps its core-text fallback instead of 0.1's literal brackets.
  test('stay unlinked text unless enabled', () => {
    const { html } = renderCarve('See :wiki[Tigers].')
    expect(html).toContain('Tigers')
    expect(html).not.toContain('<a ')
  })

  test('match entry names in any script', () => {
    const root = site({
      'docs/tokyo.crv': '---\nslug: 東京\n---\n', 'docs/cafe.crv': '---\nslug: Cafe\u0301\n---\n',
      'docs/caf.crv': 'x', 'docs/warn.crv': '---\nslug: ⚠️\n---\n', 'docs/sub.crv': '---\nslug: 東京/⚠️\n---\n',
    })
    const { html, warnings } = renderCarve(':wiki[東京] :wiki[Café] :wiki[大阪] :wiki[❤️] :wiki[東京/❤️]', { wikilinks: { collections: [{ base: 'docs', url: '/docs/{id}/' }] } }, undefined, root)
    expect([...html.matchAll(/href="(\/docs\/[^"]*)"/g)].map(match => decodeURIComponent(match[1]!))).toEqual(['/docs/東京/', '/docs/Cafe\u0301/'])
    expect(warnings.filter(warning => warning.startsWith('Wiki link'))).toEqual(['Wiki link :wiki[大阪] matches no collection entry', 'Wiki link :wiki[❤️] matches no collection entry', 'Wiki link :wiki[東京/❤️] matches no collection entry'])
  })

  test('use the carve-js slug when enabled without collections', () => {
    expect(renderCarve('See :wiki[Big Cats].', { wikilinks: true }).html).toContain('href="big-cats"')
  })

  test('resolve against collection ids, file names and frontmatter slugs', () => {
    const root = site(docs)
    const { html, warnings } = renderCarve(':wiki[Getting Started] :wiki[Tigers|big cats] :wiki[guides/tigers#stripes] :wiki[custom-slug] :wiki[#top]', options(root), undefined, root)
    expect(html).toContain('<a href="/docs/getting-started/" class="wikilink" data-wikilink="Getting Started">Getting Started</a>')
    expect(html).toContain('href="/docs/guides/tigers/"')
    expect(html).toContain('>big cats</a>')
    expect(html).toContain('href="/docs/guides/tigers/#stripes"')
    expect(html).toContain('href="/docs/custom-slug/"')
    expect(html).toContain('href="#top"')
    expect(warnings).toEqual([])
  })

  test('warn on a missing or ambiguous target and keep the default slug', () => {
    const root = site(docs)
    const { html, warnings } = renderCarve(':wiki[Lions] :wiki[dup] :wiki[Lions] :wiki[wrong/tigers]', options(root), undefined, root)
    expect(html).toContain('href="lions"')
    expect(html).toContain('href="wrong/tigers"')
    expect(warnings).toEqual([
      'Wiki link :wiki[Lions] matches no collection entry',
      'Wiki link :wiki[dup] matches several collection entries: /docs/a/dup/, /docs/b/dup/',
      'Wiki link :wiki[wrong/tigers] matches no collection entry',
    ])
  })

  test('report an id present in two collections as ambiguous', () => {
    const root = site({ 'docs/home.crv': 'D\n', 'blog/home.crv': 'B\n' })
    const { warnings } = renderCarve(':wiki[home]', { wikilinks: { collections: [{ base: 'docs', url: '/docs/{id}/' }, { base: 'blog', url: '/blog/{id}/' }] } }, undefined, root)
    expect(warnings).toEqual(['Wiki link :wiki[home] matches several collection entries: /docs/home/, /blog/home/'])
  })

  test('try a custom resolver first', () => {
    const root = site(docs)
    const resolve = (page: string) => page === 'Tigers' ? 'https://example.org/tigers' : undefined
    const { html } = renderCarve(':wiki[Tigers] :wiki[Getting Started]', { wikilinks: { ...options(root).wikilinks, resolve } }, undefined, root)
    expect(html).toContain('href="https://example.org/tigers"')
    expect(html).toContain('href="/docs/getting-started/"')
  })

  test('resolve relative collection bases against the Vite root and see new entries after a watch event', async () => {
    const root = site(docs)
    const plugin = carveVitePlugin({ wikilinks: { collections: [{ base: 'src/content/docs', url: '/docs/{id}/' }] } })
    hook<(c: { root: string }) => void>(plugin, 'configResolved')({ root })
    const transform = async (s: string) => (await hook<(this: unknown, s: string, id: string) => Promise<{ code: string }>>(plugin, 'transform').call({ warn: vi.fn(), addWatchFile: vi.fn() }, s, join(root, 'src/pages/x.crv'))).code
    expect(await transform(':wiki[Tigers]')).toContain('/docs/guides/tigers/')
    expect(await transform(':wiki[Lions]')).toContain('href=\\"lions\\"')
    writeFileSync(join(root, 'src/content/docs/lions.crv'), '# Lions\n')
    hook<(id: string) => void>(plugin, 'watchChange')(join(root, 'src/content/docs/lions.crv'))
    expect(await transform(':wiki[Lions]')).toContain('/docs/lions/')
  })

  test('relink loader entries when a target is added', async () => {
    const root = site({ 'docs/home.crv': 'See :wiki[Lions].\n' })
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const store = new Map<string, any>()
    const logger = { warn: vi.fn(), error: vi.fn() }
    const context = { config: { root: pathToFileURL(root + '/') }, store: { get: (id: string) => store.get(id), set: (e: any) => store.set(e.id, e), keys: () => [...store.keys()], delete: (id: string) => store.delete(id) },
      watcher, parseData: async ({ data }: any) => data, generateDigest: JSON.stringify, logger } as unknown as LoaderContext
    await carveLoader({ base: './docs', wikilinks: { collections: [{ base: './docs', url: '/docs/{id}/' }] } }).load(context)
    expect(store.get('home').rendered.html).toContain('href="lions"')
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(':wiki[Lions] matches no collection entry'))
    writeFileSync(join(root, 'docs/lions.crv'), '# Lions\n')
    for (const handler of watcher.listeners('add')) await handler(join(root, 'docs/lions.crv'))
    expect(store.get('home').rendered.html).toContain('href="/docs/lions/"')
    writeFileSync(join(root, 'docs/lions.crv'), '---\nslug: big-cats\n---\n\n# Lions\n')
    for (const handler of watcher.listeners('change')) await handler(join(root, 'docs/lions.crv'))
    expect(store.get('home').rendered.html).toContain('href="lions"')
  })

  test('watch collection directories outside the loader base', async () => {
    const root = site({ 'docs/home.crv': 'See :wiki[Lions].\n', 'animals/lions.crv': '# Lions\n' })
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const store = new Map<string, any>()
    const context = { config: { root: pathToFileURL(root + '/') }, store: { get: (id: string) => store.get(id), set: (e: any) => store.set(e.id, e), keys: () => [...store.keys()], delete: (id: string) => store.delete(id) },
      watcher, parseData: async ({ data }: any) => data, generateDigest: JSON.stringify, logger: { warn: vi.fn(), error: vi.fn() } } as unknown as LoaderContext
    await carveLoader({ base: './docs', wikilinks: { collections: [{ base: './animals', url: '/animals/{id}/' }] } }).load(context)
    expect(store.get('home').rendered.html).toContain('href="/animals/lions/"')
    expect(watcher.add).toHaveBeenCalledWith([join(root, 'docs'), join(root, 'animals')])
    rmSync(join(root, 'animals/lions.crv'))
    for (const handler of watcher.listeners('unlink')) await handler(join(root, 'animals/lions.crv'))
    expect(store.get('home').rendered.html).toContain('href="lions"')
  })
})

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { LoaderContext } from 'astro/loaders'
import { carveLoader } from './loader.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFragment } from 'parse5'
import type { Plugin } from 'vite'
import { describe, expect, test, vi } from 'vitest'
import { codeCollector, createCarveHighlighter, highlighterFor } from './highlight.js'
import { renderCarve, type CarveTransformOptions } from './transform.js'
import { carveVitePlugin } from './vite-plugin.js'

async function render(source: string, options = {}) {
  const collector = codeCollector(await createCarveHighlighter(options))
  const result = renderCarve(source, {}, undefined, undefined, undefined, [], collector.codeBlockRenderer)
  return collector.apply(result.html)
}

describe('Shiki highlighting', () => {
  test('highlights a fence in a bundled language with the default theme', async () => {
    const html = await render('``` ts\nconst a: number = 1\n```\n')
    expect(html).toMatch(/<pre class="shiki github-dark" style="[^"]*" tabindex="0" data-language="ts"><code>/)
    expect(html).toContain('<span style="color:#F97583">const</span>')
  })

  test('highlights a Carve fence with the carve-grammars grammar and styling marks', async () => {
    const html = await render('``` carve\n*bold* and {~gone~}\n```\n')
    expect(html).toContain('data-language="carve"')
    expect(html).toContain('data-carve-strike')
  })

  test('scopes the twelve exact arrows without styling near misses', async () => {
    const highlighter = await createCarveHighlighter()
    const arrows = [
      '-->', '<--', '<-->', '==>', '<==', '<==>',
      '--->', '<---', '<--->', '===>', '<===', '<===>',
    ]
    for (const arrow of arrows) {
      const html = await highlighter.highlight({ lang: 'carve', code: arrow })
      const escaped = arrow.replaceAll('<', '&#x3C;')
      expect(html).toContain(`<span style="color:#79B8FF">${escaped}</span>`)
    }
    for (const plain of ['<=>', '<->', '!==']) {
      const html = await highlighter.highlight({ lang: 'carve', code: plain })
      expect(html).not.toContain('color:#79B8FF')
    }
  })

  test('allows the first Carve grammar compilation to exceed Shiki\'s default line limit', async () => {
    for (let readsBeforeJump = 1; readsBeforeJump <= 15; readsBeforeJump++) {
      const highlighter = await createCarveHighlighter()
      const now = Date.now
      const start = now()
      let reads = 0
      Date.now = () => (reads++ < readsBeforeJump ? start : start + 3_000)
      try {
        const html = await highlighter.highlight({ lang: 'carve', code: '= Title\n\nA *bold* line.\n' })
        expect(html).toContain('Title')
      } finally {
        Date.now = now
      }
    }
  }, 180_000)

  test('highlights a CSV fence body inside a Carve fence', async () => {
    const html = await render('```` carve\n``` csv\na,b\n```\n````\n')
    expect(html).toContain('<span style="color:#79B8FF;font-weight:bold">a</span><span style="color:#F97583">,</span>')
  })

  test('keeps the plain engine output for a fence without a language or with an unknown one', async () => {
    const html = await render('```\nplain\n```\n\n``` nosuchlang\nx < y\n```\n')
    expect(html).toContain('<pre><code>plain\n</code></pre>')
    expect(html).toContain('<pre><code class="language-nosuchlang">x &lt; y\n</code></pre>')
    expect(html).not.toContain('shiki')
  })

  test('carries fence attributes and the title onto the highlighted pre', async () => {
    const html = await render('{#ex .wide data-x="1"}\n``` js "src/a.js"\nlet a\n```\n')
    expect(html).toContain('id="ex"')
    expect(html).toMatch(/class="shiki github-dark wide"/)
    expect(html).toContain('data-x="1"')
    expect(html).toContain('title="src/a.js"')
  })

  test.each([['`highlight: true`', true], ['options', { themes: { light: 'github-light', dark: 'github-dark' }, wrap: true }]] as const)(
    'writes the same attributes as the engine with %s', async (_, highlight) => {
      const source = '{#ex .wide srcdoc=a style="color:red" title="a \\" & <b>" href="file:///a" data-language=demo tabindex=1 hidden=""}\n``` js "T"\nlet a\n```\n\n{style="background:url(//example.com/a)"}\n``` js\nlet b\n```\n^ Caption\n'
      const plugin = async (on: CarveTransformOptions['highlight']) => {
        const transform = carveVitePlugin({ highlight: on, render: { idPrefix: 'p-' } }).transform as unknown as (this: unknown, s: string, id: string) => Promise<{ code: string }>
        const { code } = await transform.call({ warn: vi.fn(), addWatchFile: vi.fn() }, source, join(tmpdir(), 'a.crv'))
        return JSON.parse(/^export const html = (.*);$/m.exec(code)![1]!) as string
      }
      const attributes = (html: string) => [...html.matchAll(/<pre(?:"[^"]*"|[^">])*>/g)].map(([tag]) => {
        const [pre] = parseFragment(tag).childNodes
        return new Map(pre && 'attrs' in pre ? pre.attrs.map(a => [a.name, a.value]) : [])
      })
      const plain = attributes(await plugin(false))
      const shiki = attributes(await plugin(highlight))
      expect(shiki).toHaveLength(2)
      expect(shiki[0]!.get('id')).toBe('p-ex')
      expect(shiki[0]!.get('style')).toMatch(/^.*#24292e.*;color:red/)
      expect(shiki[0]!.get('class')).toMatch(/^shiki .* ?wide$/)
      expect(shiki[0]!.has('srcdoc')).toBe(false)
      expect(shiki[0]!.get('href')).toBe('')
      expect(shiki[1]!.get('style')).not.toContain('url(')
      for (const [i, map] of shiki.entries()) {
        const added = i === 0 ? [] : ['class', 'style', 'tabindex', 'data-language']
        expect([...map.keys()].sort()).toEqual([...new Set([...plain[i]!.keys(), ...added])].sort())
        for (const [name, value] of plain[i]!) if (name !== 'class' && name !== 'style') expect(map.get(name)).toBe(value)
      }
    })

  test.each(['dataLanguage', 'data-language'])('writes data-language once when a transformer sets %s', async (name) => {
    const transformers = [{ pre(node: { properties: Record<string, unknown> }) { node.properties[name] = 'other' } }]
    const html = await render('``` js\na\n```\n\n{data-language=demo}\n``` js\nb\n```\n', { transformers })
    expect(html.match(/data-language="[^"]*"/g)).toEqual(['data-language="js"', 'data-language="demo"'])
  })

  test('numbers and highlights lines on a plain code block', async () => {
    const html = await render('{.line-numbers data-line-start=42 data-highlight=1,3-5}\n```js\na\nb\nc\n```\n')
    expect(html).toContain('data-line-start="42"')
    expect(html).toContain('data-highlight="1,3-5"')
    expect(html).toMatch(/class="line highlighted-line" data-line-number="42"/)
    expect(html).toMatch(/class="line" data-line-number="43"/)
    expect(html).toMatch(/class="line highlighted-line" data-line-number="44"/)
    expect(html).toContain('class="line-number" aria-hidden="true"')
    expect(html).toContain('>42</span>')
  })

  test('reads line options from the inner pre of a captioned code block', async () => {
    const html = await render('{.line-numbers data-line-start=7 data-highlight=2}\n```js\na\nb\n```\n^ A sample.\n')
    expect(html).toMatch(/<figure(?: [^>]*)?>/)
    expect(html).toMatch(/<pre[^>]*has-line-numbers[^>]*data-line-start="7"/)
    expect(html).toMatch(/class="line highlighted-line" data-line-number="8"/)
  })

  test('uses the default start and no highlights for invalid values', async () => {
    const html = await render('{.line-numbers data-line-start=auto data-highlight="1, 2"}\n```js\na\nb\n```\n')
    expect(html).toContain('data-line-number="1"')
    expect(html).not.toContain('highlighted-line')
  })

  test('reads HTML attribute names without case sensitivity', async () => {
    const html = await render('{.line-numbers data-Line-Start=7 data-Highlight=2}\n```js\na\nb\n```\n')
    expect(html).toContain('data-line-number="7"')
    expect(html).toMatch(/class="line highlighted-line" data-line-number="8"/)
  })

  test('honors dual themes, aliases and wrap from shikiConfig', async () => {
    const html = await render('``` mylang\nlet a\n```\n', {
      themes: { light: 'github-light', dark: 'github-dark' },
      langAlias: { mylang: 'js' },
      wrap: true,
    })
    expect(html).toContain('shiki-themes github-light github-dark')
    expect(html).toContain('--shiki-dark:')
    expect(html).toContain('white-space:pre-wrap')
    expect(html).toContain('data-language="mylang"')
  })

  test('treats names of Object.prototype members as unknown languages', async () => {
    for (const options of [{}, { langAlias: { mylang: 'js' } }]) {
      expect(await render('```constructor\nx\n```\n', options)).toContain('<pre><code class="language-constructor">x\n</code></pre>')
    }
  })

  test('replaces the markers of all fences in one pass', async () => {
    const markers: string[] = []
    // A second pass would also replace the marker in the first block's output.
    const collector = codeCollector({ accepts: () => true, highlight: async block => block.code === 'a' ? `$&${markers[1]}` : 'B' })
    type Node = Parameters<typeof collector.codeBlockRenderer>[0]
    for (const value of ['a', 'b']) markers.push(collector.codeBlockRenderer({ syntax: 'js', value } as Node, '<pre></pre>') as string)
    expect(await collector.apply(`${markers[1]} ${markers[0]}`)).toBe(`B $&${markers[1]}`)
  })

  test('shares one highlighter across renders with the same settings', () => {
    expect(highlighterFor(undefined)).toBeUndefined()
    expect(highlighterFor(true)).toBe(highlighterFor(true))
    const config = { theme: 'nord' as const }
    expect(highlighterFor(true, config)).toBe(highlighterFor(config))
  })

  test('is off by default in the Vite plugin and on when asked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'astro-carve-shiki-'))
    try {
      const run = async (plugin: Plugin) => {
        const h = plugin.transform as unknown as (this: unknown, s: string, id: string) => Promise<{ code: string }>
        return (await h.call({ warn: vi.fn(), addWatchFile: vi.fn() }, '``` ts\nlet a\n```\n', join(root, 'a.crv'))).code
      }
      expect(await run(carveVitePlugin())).not.toContain('shiki')
      expect(await run(carveVitePlugin({ highlight: true }))).toContain('class=\\"shiki github-dark\\"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('uses the project shikiConfig in the content loader', async () => {
    const root = mkdtempSync(join(tmpdir(), 'astro-carve-shiki-loader-'))
    try {
      writeFileSync(join(root, 'page.crv'), '``` ts\nlet a\n```\n')
      const store = new Map<string, any>()
      const context = { config: { root: pathToFileURL(root + '/'), markdown: { shikiConfig: { theme: 'nord', themes: {}, langs: [], wrap: false, transformers: [] } } },
        store: { get: (id: string) => store.get(id), set: (e: any) => store.set(e.id, e), keys: () => [...store.keys()], delete: () => {} },
        parseData: async ({ data }: any) => data, generateDigest: JSON.stringify, logger: { warn: vi.fn() } } as unknown as LoaderContext
      await carveLoader({ base: root, highlight: true }).load(context)
      expect(store.get('page').rendered.html).toContain('class="shiki nord"')
      expect(store.get('page').rendered.html).toContain('overflow-x:auto')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

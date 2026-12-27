import { build } from 'vite'
import { describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { carveVitePlugin } from './vite-plugin.js'
import {
  emitModule,
  parseSimpleFrontmatter,
  renderCarve,
} from './transform.js'
import type { Plugin } from 'vite'

function runTransform(plugin: Plugin, source: string, id: string) {
  const hook = plugin.transform
  if (!hook) throw new Error('plugin has no transform hook')
  const fn = typeof hook === 'function' ? hook : hook.handler
  return fn.call({} as never, source, id)
}

const SAMPLE = [
  '---',
  'title: My Carve Page',
  'draft: false',
  '---',
  '',
  '# Hello Carve',
  '',
  'A paragraph with *bold* and _italic_ text.',
  '',
  '- one',
  '- two',
  '- three',
  '',
].join('\n')

describe('renderCarve', () => {
  test('renders a heading', () => {
    const { html } = renderCarve('# Hello Carve')
    expect(html).toContain('<h1')
    expect(html).toContain('Hello Carve</h1>')
  })

  test('renders bold (strong) inline', () => {
    const { html } = renderCarve('A paragraph with *bold* text.')
    expect(html).toContain('<strong>bold</strong>')
  })

  test('renders 0.2 braced underline inline', () => {
    const { html } = renderCarve('A paragraph with {_underline_} text.')
    expect(html).toContain('<u>underline</u>')
  })

  test('expands a contained include for a file-backed render', () => {
    const root = mkdtempSync(join(tmpdir(), 'astro-carve-includes-'))
    try {
      const page = join(root, 'pages', 'index.crv')
      mkdirSync(join(root, 'pages'))
      writeFileSync(join(root, 'shared.crv'), 'Included text.')
      const { html } = renderCarve('{{ ../shared.crv }}', { includeRoot: root }, page)
      expect(html).toContain('Included text.')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('refuses a relative include root instead of rooting it at the cwd', () => {
    const root = mkdtempSync(join(tmpdir(), 'astro-carve-relroot-'))
    try {
      const page = join(root, 'pages', 'index.crv')
      mkdirSync(join(root, 'pages'))
      expect(() => renderCarve('{{ shared.crv }}', { includeRoot: '..' }, page)).toThrow(
        /absolute path/,
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('renders an unordered list with all items', () => {
    const { html } = renderCarve('- one\n- two\n- three\n')
    expect(html).toContain('<ul>')
    expect(html).toContain('<li>one</li>')
    expect(html).toContain('<li>two</li>')
    expect(html).toContain('<li>three</li>')
  })

  test('exposes raw frontmatter and parsed frontmatterData', () => {
    const { frontmatter, frontmatterData } = renderCarve(SAMPLE)
    expect(frontmatter).not.toBeNull()
    expect(frontmatter?.content).toContain('title: My Carve Page')
    expect(frontmatterData.title).toBe('My Carve Page')
    expect(frontmatterData.draft).toBe(false)
  })
})

describe('parseSimpleFrontmatter', () => {
  test('parses scalars: string, number, boolean, quoted', () => {
    const data = parseSimpleFrontmatter(
      ['title: Hello', 'count: 42', 'draft: true', 'slug: "my-slug"'].join(
        '\n',
      ),
    )
    expect(data.title).toBe('Hello')
    expect(data.count).toBe(42)
    expect(data.draft).toBe(true)
    expect(data.slug).toBe('my-slug')
  })
})

describe('emitModule', () => {
  test('emits html + default export + frontmatter exports', () => {
    const result = renderCarve(SAMPLE)
    const code = emitModule(result)
    expect(code).toContain('export const html =')
    expect(code).toContain('export const source =')
    expect(code).toContain('export const frontmatter =')
    expect(code).toContain('export const frontmatterData =')
    expect(code).toContain('export default html;')
  })
})

describe('carveVitePlugin', () => {
  test('transforms .crv modules into html-exporting modules', async () => {
    const plugin = carveVitePlugin()
    const result = await runTransform(plugin, '# Hello', '/tmp/example.crv')
    expect(result).toBeTruthy()
    if (!result || typeof result === 'string') throw new Error('no result')
    expect(result.code).toContain('Hello</h1>')
    expect(result.code).toContain('export default html;')
  })

  test('ignores .carve modules', async () => {
    const plugin = carveVitePlugin()
    const result = await runTransform(plugin, '# Hi', '/tmp/example.carve')
    expect(result).toBeNull()
  })

  test('ignores non-Carve modules', async () => {
    const plugin = carveVitePlugin()
    const result = await runTransform(plugin, '# Hello', '/tmp/example.md')
    expect(result).toBeNull()
  })

  test('strips a query suffix before matching the id', async () => {
    const plugin = carveVitePlugin()
    const result = await runTransform(
      plugin,
      '# Q',
      '/tmp/example.crv?t=123',
    )
    expect(result).toBeTruthy()
    if (!result || typeof result === 'string') throw new Error('no result')
    expect(result.code).toContain('Q</h1>')
  })
})


test('YAML metadata retains nested values and dates in generated modules', async () => {
  const result = renderCarve('---\ntags: [one, two]\npubDate: 2026-10-03\n---\n\n# Metadata')
  expect(result.frontmatterData.tags).toEqual(['one','two'])
  expect(result.frontmatterData.pubDate).toBeInstanceOf(Date)
  const module = await import('data:text/javascript;base64,' + Buffer.from(emitModule(result)).toString('base64'))
  expect(module.frontmatterData.pubDate).toBeInstanceOf(Date)
  expect(result.headings).toEqual([{ depth:1, slug:'Metadata', text:'Metadata' }])
})

test('generated modules keep YAML numbers and binary values that JSON cannot hold', async () => {
  const result = renderCarve('---\nlimits: [.inf, -.inf, .nan, 1]\nblob: !!binary SGk=\n---\n')
  const module = await import('data:text/javascript;base64,' + Buffer.from(emitModule(result)).toString('base64'))
  expect(module.frontmatterData).toEqual({ limits: [Infinity, -Infinity, NaN, 1], blob: Uint8Array.from([72, 105]) })
  expect(module.frontmatterData).toEqual(result.frontmatterData)
  expect(() => renderCarve('---\n!!binary SGk=\n---\n')).toThrow('must be a mapping')
})

test('leaves raw and url imports to Vite and always imports images as URLs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'astro-carve-vite-'))
  try {
    const source = '![Logo](logo.svg?raw) ![Icon](logo.svg?v=1&raw) ![Plain](logo.svg?v=2)\n'
    writeFileSync(join(root, 'doc.crv'), source)
    writeFileSync(join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(join(root, 'entry.js'), 'export { default as html } from "./doc.crv"; export { default as raw } from "./doc.crv?raw"; export { default as url } from "./doc.crv?url"')
    const output = await build({ root, configFile: false, logLevel: 'silent', plugins: [carveVitePlugin()],
      build: { ssr: join(root, 'entry.js'), write: false, assetsInlineLimit: 0 } }) as { output: { type: string; code: string }[] }
    const module = await import('data:text/javascript;base64,' + Buffer.from(output.output.find(chunk => chunk.type === 'chunk')!.code).toString('base64'))
    expect(module.raw).toBe(source)
    expect(module.url).toMatch(/^\/assets\/doc-[^/]+\.crv$/)
    expect([...module.html.matchAll(/src="([^"]*)"/g)].map(match => match[1])).toEqual([
      expect.stringMatching(/^\/assets\/logo-[^/]+\.svg$/),
      expect.stringMatching(/^\/assets\/logo-[^/]+\.svg\?v=1$/),
      expect.stringMatching(/^\/assets\/logo-[^/]+\.svg\?v=2$/),
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

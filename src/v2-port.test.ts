import { tabsExtensions, tabsRenderer } from '@markup-carve/carve'
import { describe, expect, test } from 'vitest'
import { renderCarve } from './transform.js'

describe('Carve 0.2 public API boundary', () => {
  test('reads page frontmatter only from line 1, not from a later typed block', () => {
    expect(renderCarve('x\n\n{#m}\n---yaml\nauthor: Ada\n---\n').frontmatter).toBeNull()
    const both = renderCarve('---\ntitle: T\n---\n\nx\n\n---yaml\nauthor: Ada\n---\n')
    expect(both.frontmatterData).toEqual({ title: 'T' })
    expect(renderCarve('{#m}\n---yaml\ntitle: T\n---\n').frontmatterData).toEqual({ title: 'T' })
  })

  test('renders the leaf extension line, a glued div name and an empty note body', () => {
    const { html } = renderCarve('::youtube[dQw4w9WgXcQ]{title="T" width=640}\n\n:::note\nA note.\n:::\n\nText.[^1]\n\n[^1]: {%%}\n')
    expect(html).toContain('<div class="ext-youtube" title="T" width="640">dQw4w9WgXcQ</div>')
    expect(html).toContain('<aside class="admonition note"')
    expect(html).toContain('<li id="fn1">')
  })

  test('uses the resolved tree for heading metadata and HTML', () => {
    const result = renderCarve('# Café\n\nText.\n', { render: { headingIds: 'ascii-lower' } })
    expect(result.headings).toEqual([{ depth: 1, slug: 'cafe', text: 'Café' }])
    expect(result.html).toContain('id="cafe"')
  })

  test('keeps a no-path direct render safe when an include root is given', () => {
    const result = renderCarve('{{ missing.crv }}', { includeRoot: process.cwd() })
    expect(result.html).toContain('{{ missing.crv }}')
    expect(result.dependencies).toEqual([])
  })

  test('includes visible mentions and symbols in heading metadata', () => {
    const result = renderCarve('= Hello @alice :smile:\n', { render: { symbols: { smile: 'happy' } } })
    expect(result.headings[0]).toEqual({ depth: 1, slug: 'Hello-alice', text: 'Hello @alice happy' })
  })

  test('keeps raw HTML off and uses the engine URL policy', () => {
    const source = '`<script>alert(1)</script>`{=html}\n\n[x](javascript:alert(1))\n'
    const safe = renderCarve(source)
    expect(safe.html).not.toContain('<script>')
    expect(safe.html).toContain('href=""')
    expect(safe.warnings.some(warning => warning.includes('[destination-denied]'))).toBe(true)
    expect(renderCarve(source, { render: { rawHtml: true } }).html).toContain('<script>')
  })

  test('forwards named 0.2 extensions and renderers', () => {
    const source = ':::: tabs\n::: tab "Install"\nRun.\n:::\n::::\n'
    const result = renderCarve(source, { render: {
      extensions: tabsExtensions,
      renderers: { 'carve.tabs': tabsRenderer },
    } })
    expect(result.html).toContain('class="tabs"')
    expect(result.html).toContain('Install')
  })
})

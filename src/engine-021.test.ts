import { tabs } from '@markup-carve/carve/extensions'
import { describe, expect, test } from 'vitest'
import { renderCarve } from './transform.js'

describe('Carve 0.2.1 rendering', () => {
  test('forwards a bundled standard extension', () => {
    const html = renderCarve(':::: tabs\n::: tab "Install"\nRun.\n:::\n::::\n', { render: tabs() }).html
    expect(html).toContain('class="tabs"')
  })

  test('keeps the short comparison spelling as text and renders the long arrow', () => {
    const { html } = renderCarve('A <=> B\n\n---> <--- <---> ===> <=== <===>\n')
    expect(html).toContain('A &lt;=&gt; B')
    expect(html).toContain('⟶ ⟵ ⟷ ⟹ ⟸ ⟺')
  })
})

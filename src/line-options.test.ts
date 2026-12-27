import { expect, test } from 'vitest'
import { lineOptionsTransformer } from './line-options.js'

/** The highlighted lines of a block with `count` lines. */
function highlighted(value: string, count: number): number[] {
  const transformer = lineOptionsTransformer({ keyValues: [['data-highlight', value]] })
  const lines: number[] = []
  let line = 0
  const context = { addClassToHast: () => { lines.push(line) } } as never
  transformer.preprocess!.call(context, '', {} as never)
  while (line < count) transformer.line!.call(context, { type: 'element', tagName: 'span', properties: {}, children: [] }, ++line)
  return lines
}

test.each([
  ['5,1-2,4', 6, [1, 2, 4, 5]],
  ['1-6,2,3-4,8', 9, [1, 2, 3, 4, 5, 6, 8]],
  ['2-3,2-5,2', 6, [2, 3, 4, 5]],
  ['3-99999999999999999999,1', 4, [1, 3, 4]],
  ['1,4-3', 4, []],
  ['99999999999999999999-99999999999999999998,1', 4, []],
])('highlights the lines of %s', (value, count, lines) => {
  expect(highlighted(value, count)).toEqual(lines)
})

test('does not compare each line with every entry of a long list', () => {
  const count = 20_000
  const list = Array.from({ length: count }, (_, i) => count + i + 1).join(',')
  const started = performance.now()
  expect(highlighted(list, count)).toEqual([])
  expect(performance.now() - started).toBeLessThan(1_000)
})

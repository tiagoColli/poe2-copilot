import { describe, expect, test } from 'vitest'
import {
  comparisonProblems,
  formatComparison,
  type SizeRow,
} from './tool-count.ts'

const row = (
  id: string,
  size: number,
  extra: Partial<SizeRow> = {},
): SizeRow => ({
  id,
  size,
  called: ['kb_search'],
  hit: true,
  tokens: 10,
  cost: 0.01,
  ...extra,
})

describe('the tool-count comparison', () => {
  test('is complete when every case ran at both sizes', () => {
    const rows = [row('a', 10), row('a', 30), row('b', 10), row('b', 30)]
    expect(comparisonProblems(rows, ['a', 'b'], [10, 30])).toEqual([])
  })

  test('a case stopped by the ceiling at one size makes the comparison partial', () => {
    const rows = [
      row('a', 10),
      row('a', 30),
      row('b', 10),
      row('b', 30, { notRun: 'not run: cost ceiling', hit: false }),
    ]
    expect(comparisonProblems(rows, ['a', 'b'], [10, 30])).toEqual([
      'b at 30 tools: not run: cost ceiling',
    ])
  })

  test('a harness error is a problem, and not counted as a tool-choice miss', () => {
    const rows = [
      row('a', 10),
      row('a', 30, { error: 'model down', hit: false }),
    ]
    expect(comparisonProblems(rows, ['a'], [10, 30])).toEqual([
      'a at 30 tools: error: model down',
    ])
    const text = formatComparison(rows, 1, [10, 30]).join('\n')
    expect(text).toContain(
      '30 tools: expected tools called 0/0 (0 of 1 cases measured)',
    )
    expect(text).toContain('a: NOT MEASURED, error: model down')
  })

  test('a case with no row at a size is a problem, and an unknown cost is one too', () => {
    const rows = [row('a', 10, { costUnknown: true })]
    expect(comparisonProblems(rows, ['a'], [10, 30])).toEqual([
      'a at 30 tools: no row',
      'a at 10 tools: a call had no reported cost',
    ])
  })
})

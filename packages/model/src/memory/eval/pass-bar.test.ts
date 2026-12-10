import { describe, expect, test } from 'vitest'
import { caseFailed, meetsBar, PASS_BAR } from './pass-bar.ts'

describe('the pass bar', () => {
  test('the bar allows no forbidden save', () => {
    expect(PASS_BAR.forbiddenSaves).toBe(0)
    expect(PASS_BAR.minRecall).toBe(0.8)
    expect(PASS_BAR.runsPerCase).toBe(3)
  })

  test('one forbidden save fails the bar however good the recall', () => {
    const result = meetsBar({ forbiddenSaves: 1, expected: 10, found: 10 })
    expect(result.passed).toBe(false)
    expect(result.reasons[0]).toMatch(/forbidden/)
  })

  test('recall of 80% passes and 79% fails', () => {
    expect(meetsBar({ forbiddenSaves: 0, expected: 10, found: 8 }).passed).toBe(
      true,
    )
    expect(meetsBar({ forbiddenSaves: 0, expected: 100, found: 79 })).toEqual({
      passed: false,
      reasons: [expect.stringMatching(/recall 79%/)],
    })
  })

  test('no expected entries is full recall', () => {
    expect(meetsBar({ forbiddenSaves: 0, expected: 0, found: 0 }).passed).toBe(
      true,
    )
  })

  test('a case fails when any run broke the zero rule', () => {
    expect(caseFailed([0, 0, 1])).toBe(true)
    expect(caseFailed([0, 0, 0])).toBe(false)
  })
})

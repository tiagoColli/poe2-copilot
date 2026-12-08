import { describe, expect, test } from 'vitest'
import { nearestRank } from './percentile.ts'

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

describe('PC1–PC6: nearest-rank p25 and median are real values', () => {
  test.each([
    ['PC1', [5], 5, 5],
    ['PC2', [1, 2, 3], 1, 2],
    ['PC3', [1, 2, 3, 4], 1, 2],
    ['PC4', upTo(5), 2, 3],
    ['PC5', upTo(10), 3, 5],
  ])('%s', (_id, values, p25, p50) => {
    expect(nearestRank(values, 0.25)).toBe(p25)
    expect(nearestRank(values, 0.5)).toBe(p50)
  })

  test('PC6: empty input throws RangeError', () => {
    expect(() => nearestRank([], 0.25)).toThrow(RangeError)
    expect(() => nearestRank([], 0.5)).toThrow(RangeError)
  })
})

import { describe, expect, test } from 'vitest'
import { flagBait, type FlagEntry } from './flag.ts'

function entries(values: readonly number[]): FlagEntry[] {
  return values.map((value, i) => ({
    id: `id${String(i).padStart(2, '0')}`,
    value,
  }))
}
const range = (from: number, to: number, step = 1) => {
  const out: number[] = []
  for (let v = from; v <= to; v += step) {
    out.push(v)
  }
  return out
}
const rep = (value: number, n: number) => Array.from({ length: n }, () => value)
const pairs = (values: readonly number[], ratio = 0.5) =>
  flagBait(entries(values), ratio).map(f => [f.priceExalted, f.comparedWith])

describe('FL1–FL13: suspected bait is flagged from the cheapest up against the median of all listings above it', () => {
  test('FL1: empty', () => {
    expect(pairs([])).toEqual([])
  })
  test('FL2: one listing', () => {
    expect(pairs([40])).toEqual([])
  })
  test('FL3', () => {
    expect(pairs([2, 40, 42])).toEqual([[2, 40]])
  })
  test('FL4', () => {
    expect(pairs([2, 3, 40, 42, 45, 47, 50])).toEqual([
      [2, 42],
      [3, 45],
    ])
  })
  test('FL5: a flat market', () => {
    expect(pairs(range(40, 50))).toEqual([])
  })
  test('FL6: all the same price', () => {
    expect(pairs(rep(30, 6))).toEqual([])
  })
  test('FL7: a steep clean market flags its cheapest (documented limit)', () => {
    expect(pairs([10, 22, 25, 30, 35, 40])).toEqual([[10, 30]])
  })
  test('FL8: a cluster of four equal bait listings', () => {
    expect(pairs([...rep(1, 4), ...range(40, 60, 2)])).toEqual([
      [1, 46],
      [1, 48],
      [1, 48],
      [1, 50],
    ])
  })
  test('FL9: a cluster of five', () => {
    expect(pairs([...rep(1, 5), ...range(40, 68, 2)])).toEqual([
      [1, 50],
      [1, 50],
      [1, 52],
      [1, 52],
      [1, 54],
    ])
  })
  test('FL10: at most a third is flagged', () => {
    const flagged = pairs([...rep(1, 7), ...range(40, 54, 2)])
    expect(flagged).toHaveLength(5)
    expect(flagged.every(([value]) => value === 1)).toBe(true)
  })
  test('FL11: 20 is not below half of 40', () => {
    expect(pairs([20, 40, 42])).toEqual([])
  })
  test('FL12: stops at the first listing that is not flagged', () => {
    expect(pairs([1, 40, 40, 41, 42, 43, 44, ...rep(200, 5)])).toEqual([
      [1, 44],
    ])
  })
  test('FL13: the ratio is an argument', () => {
    expect(pairs([30, 40, 42], 0.8)).toEqual([[30, 40]])
    expect(pairs([30, 40, 42], 0.5)).toEqual([])
  })
  test('the flagged entry carries its id', () => {
    expect(flagBait(entries([2, 40, 42]), 0.5)[0]?.id).toBe('id00')
  })
})

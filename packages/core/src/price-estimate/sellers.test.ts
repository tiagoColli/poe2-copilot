import { describe, expect, test } from 'vitest'
import { onePerSeller, type PricedListing } from './sellers.ts'

function entry(
  account: string,
  value: number,
  id = `${account}-${String(value)}`,
) {
  return {
    listing: {
      id,
      price: { amount: value, currency: 'exalted' },
      seller: { account, status: 'online' },
      indexedAt: new Date('2026-12-07T11:00:00Z'),
      method: 'psapi',
      mods: [],
    },
    value,
  } satisfies PricedListing
}

const ids = (list: readonly PricedListing[]) => list.map(e => e.listing.id)

describe('S1–S7: one listing per seller, the cheapest in exalted, ties by id', () => {
  const s1 = [entry('A', 20), entry('A', 22), entry('A', 24), entry('B', 30)]

  test('S1: the cheapest of a seller is kept', () => {
    const result = onePerSeller(s1)
    expect(ids(result.kept)).toEqual(['A-20', 'B-30'])
    expect(result.sameSeller).toBe(2)
  })

  test('S2: cheapest in exalted, not in the listed amount', () => {
    const cheap = { ...entry('A', 30, 'div') }
    const result = onePerSeller([cheap, entry('A', 25, 'ex')])
    expect(ids(result.kept)).toEqual(['ex'])
  })

  test('S3: equal prices keep the lowest id whatever the order', () => {
    const result = onePerSeller([
      entry('A', 20, 'c'),
      entry('A', 20, 'a'),
      entry('A', 20, 'b'),
    ])
    expect(ids(result.kept)).toEqual(['a'])
    expect(result.sameSeller).toBe(2)
  })

  test('S4: input order does not matter', () => {
    expect(onePerSeller([...s1].reverse())).toEqual(onePerSeller(s1))
  })

  test('S5: kept is sorted by value, then id', () => {
    const result = onePerSeller([
      entry('B', 30, 'x'),
      entry('C', 30, 'w'),
      entry('A', 10, 'z'),
    ])
    expect(ids(result.kept)).toEqual(['z', 'w', 'x'])
  })

  test('S6: empty input', () => {
    expect(onePerSeller([])).toEqual({ kept: [], sameSeller: 0 })
  })

  test('S7: accounts are compared exactly as written', () => {
    const result = onePerSeller([entry('Name#1', 20), entry('name#1', 30)])
    expect(result.kept).toHaveLength(2)
    expect(result.sameSeller).toBe(0)
  })
})

import { describe, expect, test } from 'vitest'
import type { Listing } from '../trade/index.ts'
import { estimatePrice } from './estimate.ts'
import {
  AC6_CASES,
  ALL_CASES,
  BAIT,
  listing,
  listingsOf,
  NOW,
  RATES,
  searchOf,
  type ExpectedEstimate,
} from './test-cases.ts'
import type { EstimateResult } from './types.ts'

function expectEstimate(result: EstimateResult, expected: ExpectedEstimate) {
  expect(result.ok).toBe(expected.ok)
  expect(result.used).toHaveLength(expected.used)
  expect(result.flagged).toHaveLength(expected.flagged)
  expect(result.counts.used).toBe(expected.used)
  if (result.ok) {
    expect(result.quickSell).toBe(expected.quickSell)
    expect(result.patient).toBe(expected.patient)
    expect(result.confidence.level).toBe(expected.level)
    expect(result.confidence.reasons.map(r => r.code)).toEqual(expected.reasons)
  } else {
    expect(result.reason.code).toBe(expected.code)
  }
  if (expected.excluded !== undefined) {
    expect(result.counts.excluded).toEqual(expected.excluded)
  }
  if (expected.flaggedAgainst !== undefined) {
    expect(result.flagged.map(f => f.comparedWith)).toEqual(
      expected.flaggedAgainst,
    )
  }
  if (expected.usedIds !== undefined) {
    expect(result.used.map(u => u.id)).toEqual(expected.usedIds)
  }
  if (expected.withFlagged === undefined) {
    expect(result.withFlagged).toBeUndefined()
  } else {
    expect([
      result.withFlagged?.quickSell,
      result.withFlagged?.patient,
    ]).toEqual(expected.withFlagged)
  }
}

describe('shared cases', () => {
  test.each(ALL_CASES)('AC6 cases: $name gives its expected estimate', c => {
    expectEstimate(estimatePrice(c.search, RATES, NOW), c.estimate)
  })
  test('there are six AC6 cases', () => {
    expect(AC6_CASES).toHaveLength(6)
  })
})

/** The bait case with one seller and one id per value. */
const bait = (ageHours = 1) => listingsOf(BAIT, ageHours)
const ids = (list: readonly { readonly id: string }[]) => list.map(e => e.id)

describe('E-table', () => {
  test('E2: counts by reason, used in rule order without the same-seller listing', () => {
    const listings: Listing[] = [
      ...bait(),
      { ...listing('np', 'NP', 1), price: null },
      listing('mi', 'MI', 1, 'mirror'),
      listing('dup', 'S2', 60),
    ]
    const result = estimatePrice(searchOf(listings, 60), RATES, NOW)
    expect(result.counts.fetched).toBe(10)
    expect(result.counts.used).toBe(5)
    expect(result.counts.flagged).toBe(2)
    expect(result.counts.excluded).toEqual({
      'no-price': 1,
      'unknown-currency': 1,
      'same-seller': 1,
    })
    expect(ids(result.used)).toEqual(['l02', 'l03', 'l04', 'l05', 'l06'])
    expect(result.ok && result.quickSell).toBe(42)
    expect(result.ok && result.patient).toBe(45)
  })

  test('E3: empty rates give no-rates with the counts', () => {
    const result = estimatePrice(searchOf(bait(), 60), {}, NOW)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason.code).toBe('no-rates')
    expect(result.counts).toEqual({
      fetched: 7,
      total: 60,
      used: 0,
      flagged: 0,
      excluded: { 'no-price': 0, 'unknown-currency': 0, 'same-seller': 0 },
    })
    expect(result.withFlagged).toBeUndefined()
    expect(result.used).toEqual([])
    expect(result.flagged).toEqual([])
  })

  test('E4: no listings and empty rates is no-listings', () => {
    const result = estimatePrice(searchOf([], 0), {}, NOW)
    expect(!result.ok && result.reason.code).toBe('no-listings')
  })

  test('E5: everything excluded gives no-listings', () => {
    const listings = [1, 2, 3].map(i => ({
      ...listing(`n${String(i)}`, `N${String(i)}`, 1),
      price: null,
    }))
    const result = estimatePrice(searchOf(listings), RATES, NOW)
    expect(!result.ok && result.reason.code).toBe('no-listings')
    expect(result.counts).toEqual({
      fetched: 3,
      total: 40,
      used: 0,
      flagged: 0,
      excluded: { 'no-price': 3, 'unknown-currency': 0, 'same-seller': 0 },
    })
    expect(result.used).toEqual([])
    expect(result.flagged).toEqual([])
  })

  test('E6: flags that leave too few give no estimate with withFlagged', () => {
    const result = estimatePrice(searchOf(listingsOf([2, 40, 42])), RATES, NOW)
    expect(!result.ok && result.reason.code).toBe('too-few-listings')
    expect(result.used).toHaveLength(2)
    expect(result.flagged.map(f => [f.priceExalted, f.comparedWith])).toEqual([
      [2, 40],
    ])
    expect(result.withFlagged).toEqual({ quickSell: 2, patient: 40 })
  })

  test('E7: two listings give too-few-listings and no prices', () => {
    const result = estimatePrice(searchOf(listingsOf([40, 42])), RATES, NOW)
    expect(!result.ok && result.reason.code).toBe('too-few-listings')
    expect(result.flagged).toEqual([])
    expect(result.withFlagged).toBeUndefined()
  })

  test('E8: withFlagged needs minListings among all kept', () => {
    const result = estimatePrice(
      searchOf(listingsOf([2, 40, 42])),
      RATES,
      NOW,
      {
        minListings: 5,
      },
    )
    expect(!result.ok && result.reason.code).toBe('too-few-listings')
    expect(result.flagged).toHaveLength(1)
    expect(result.withFlagged).toBeUndefined()
  })

  test('E9: a total smaller than the listings counts as the listings', () => {
    const result = estimatePrice(searchOf(bait(), 3), RATES, NOW)
    expect(result.counts.total).toBe(7)
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toContain(
      'thin-market',
    )
  })

  test.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'E10: a %s total counts as the listings',
    total => {
      const result = estimatePrice(searchOf(bait(), total), RATES, NOW)
      expect(result.counts.total).toBe(7)
    },
  )

  test('E11: an invalid now or indexedAt throws RangeError', () => {
    expect(() =>
      estimatePrice(searchOf(bait()), RATES, new Date(Number.NaN)),
    ).toThrow(RangeError)
    const broken = {
      ...listing('np', 'NP', 1),
      price: null,
      indexedAt: new Date(Number.NaN),
    }
    expect(() =>
      estimatePrice(searchOf([...bait(), broken]), RATES, NOW),
    ).toThrow(RangeError)
  })

  test('E12: withFlagged is absent when nothing is flagged', () => {
    const result = estimatePrice(
      searchOf(listingsOf([40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50])),
      RATES,
      NOW,
    )
    expect(result.flagged).toEqual([])
    expect(result.withFlagged).toBeUndefined()
  })

  test('E13: minListings is an option', () => {
    const result = estimatePrice(searchOf(listingsOf([40, 42])), RATES, NOW, {
      minListings: 2,
    })
    expect(result.ok && [result.quickSell, result.patient]).toEqual([40, 40])
  })

  test('E14: a listing newer than now has age 0', () => {
    const result = estimatePrice(searchOf(bait(-1), 60), RATES, NOW)
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
    ])
  })

  test('E15: bait past the cap stays in the main estimate, in any input order', () => {
    const baits = [4, 7, 1, 6, 2, 5, 3].map(n =>
      listing(`b${String(n)}`, `B${String(n)}`, 1),
    )
    const rest = [40, 42, 44, 46, 48, 50, 52, 54].map(v =>
      listing(`m${String(v)}`, `M${String(v)}`, v),
    )
    const result = estimatePrice(searchOf([...baits, ...rest], 60), RATES, NOW)
    expect(ids(result.flagged)).toEqual(['b1', 'b2', 'b3', 'b4', 'b5'])
    expect(result.used).toHaveLength(10)
    expect(ids(result.used)).toContain('b6')
    expect(ids(result.used)).toContain('b7')
    expect(result.ok && [result.quickSell, result.patient]).toEqual([40, 44])
  })

  test('E16: rates with a bad entry are still rates', () => {
    const result = estimatePrice(
      searchOf(listingsOf([40, 40, 40])),
      { divine: Number.NaN },
      NOW,
    )
    expect(result.ok).toBe(true)
  })

  test('E17: a search not for instant buyout lowers the confidence', () => {
    const result = estimatePrice(searchOf(bait(), 60, false), RATES, NOW)
    expect(result.ok && result.confidence.level).toBe('low')
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
      'not-instant-buyout',
    ])
  })

  test('E18: old used listings lower the confidence', () => {
    const listings = listingsOf(BAIT).map((l, i) =>
      i < 2 ? l : { ...l, indexedAt: new Date(NOW.getTime() - 48 * 3_600_000) },
    )
    const result = estimatePrice(searchOf(listings, 60), RATES, NOW)
    expect(result.ok && result.confidence.level).toBe('low')
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
      'old-listings',
    ])
  })

  test('E19: the age is the median of the used listings only', () => {
    const old = (l: Listing): Listing => ({
      ...l,
      indexedAt: new Date(NOW.getTime() - 48 * 3_600_000),
    })
    const listings = [
      ...listingsOf(BAIT).map((l, i) => (i < 2 ? old(l) : l)),
      ...[1, 2, 3, 4].map(i => ({
        ...old(listing(`np${String(i)}`, `NP${String(i)}`, 1)),
        price: null,
      })),
    ]
    const result = estimatePrice(searchOf(listings, 60), RATES, NOW)
    expect(result.ok && result.confidence.level).toBe('medium')
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
    ])
  })

  test('E20: flagged listings are left out of the age median', () => {
    const listings = listingsOf(BAIT).map((l, i) =>
      i < 4 ? { ...l, indexedAt: new Date(NOW.getTime() - 48 * 3_600_000) } : l,
    )
    const result = estimatePrice(searchOf(listings, 60), RATES, NOW)
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
    ])
  })

  test('E21: flagRatio is passed to the flag rule', () => {
    const result = estimatePrice(searchOf(bait(), 60), RATES, NOW, {
      flagRatio: 0.01,
    })
    expect(result.flagged).toEqual([])
    expect(result.used).toHaveLength(7)
  })

  test('E22: thinMarketTotal is passed to the confidence', () => {
    const result = estimatePrice(searchOf(bait(), 60), RATES, NOW, {
      thinMarketTotal: 61,
    })
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
      'thin-market',
    ])
  })

  test('E23: maxMedianAgeHours is passed to the confidence', () => {
    const result = estimatePrice(searchOf(bait(), 60), RATES, NOW, {
      maxMedianAgeHours: 0.5,
    })
    expect(result.ok && result.confidence.reasons.map(r => r.code)).toEqual([
      'few-listings',
      'old-listings',
    ])
  })

  test('E24: the listing levels are passed to the confidence', () => {
    const result = estimatePrice(searchOf(bait(), 60), RATES, NOW, {
      mediumListings: 3,
      highListings: 5,
    })
    expect(result.ok && result.confidence).toEqual({
      level: 'high',
      reasons: [],
    })
    const medium = estimatePrice(searchOf(bait(), 60), RATES, NOW, {
      mediumListings: 6,
      highListings: 8,
    })
    expect(medium.ok && medium.confidence.level).toBe('low')
  })

  test('a bad option throws before anything else', () => {
    expect(() =>
      estimatePrice(searchOf([], 0), RATES, NOW, { flagRatio: 0 }),
    ).toThrow(/flagRatio/)
  })
})

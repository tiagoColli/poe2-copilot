import { describe, expect, test } from 'vitest'
import type { Listing, ListingSearch } from '../trade/index.ts'
import { estimatePrice } from './estimate.ts'
import { DEFAULT_ESTIMATE_OPTIONS } from './options.ts'
import { NOW, RATES } from './test-cases.ts'

function seeded(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const CURRENCIES = ['exalted', 'exalted', 'divine', 'chaos', 'mirror']

function generate(seed: number): ListingSearch {
  const random = seeded(seed)
  const pick = (n: number) => Math.floor(random() * n)
  const listings: Listing[] = Array.from({ length: pick(31) }, (_, i) => ({
    id: `id${String(i)}`,
    price:
      pick(10) === 0
        ? null
        : {
            amount: pick(21),
            currency: CURRENCIES[pick(CURRENCIES.length)] ?? 'exalted',
          },
    seller: { account: `S${String(pick(12))}`, status: 'online' },
    indexedAt: new Date(NOW.getTime() - pick(73) * 3_600_000),
    method: 'psapi',
  }))
  return { total: pick(60), instantBuyout: pick(4) !== 0, listings }
}

function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = seeded(seed)
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const a = out[i]
    const b = out[j]
    if (a !== undefined && b !== undefined) {
      out[i] = b
      out[j] = a
    }
  }
  return out
}

const searches = Array.from({ length: 500 }, (_, i) => generate(i + 1))

describe('invariants over 500 seeded searches', () => {
  test('IV1: every listing is used, flagged or excluded, exactly once', () => {
    for (const search of searches) {
      const { counts, used } = estimatePrice(search, RATES, NOW)
      const excluded = Object.values(counts.excluded).reduce((a, b) => a + b, 0)
      expect(counts.used + counts.flagged + excluded).toBe(counts.fetched)
      expect(used).toHaveLength(counts.used)
    }
  })

  test('IV2: prices are real asking prices and ordered', () => {
    for (const search of searches) {
      const result = estimatePrice(search, RATES, NOW)
      if (result.ok) {
        expect(result.withFlagged !== undefined).toBe(result.flagged.length > 0)
      } else if (result.withFlagged !== undefined) {
        expect(result.flagged.length).toBeGreaterThan(0)
      }
      if (result.ok) {
        const values = result.used.map(u => u.priceExalted)
        expect(result.quickSell).toBeLessThanOrEqual(result.patient)
        expect(values).toContain(result.quickSell)
        expect(values).toContain(result.patient)
      }
    }
  })

  test('IV3: the same listings in any order give the same result', () => {
    for (const [i, search] of searches.entries()) {
      const expected = estimatePrice(search, RATES, NOW)
      for (let k = 0; k < 5; k++) {
        const again = estimatePrice(
          { ...search, listings: shuffled(search.listings, i * 10 + k) },
          RATES,
          NOW,
        )
        expect(again).toEqual(expected)
      }
    }
  })

  test('IV4: at most a third is flagged, each below the ratio of its median', () => {
    for (const search of searches) {
      const result = estimatePrice(search, RATES, NOW)
      const kept = result.used.length + result.flagged.length
      expect(result.flagged.length).toBeLessThanOrEqual(Math.floor(kept / 3))
      for (const f of result.flagged) {
        expect(f.priceExalted).toBeLessThan(
          DEFAULT_ESTIMATE_OPTIONS.flagRatio * f.comparedWith,
        )
      }
    }
  })

  test('the generator reaches the interesting cases', () => {
    const results = searches.map(s => estimatePrice(s, RATES, NOW))
    expect(results.some(r => r.ok)).toBe(true)
    expect(results.some(r => r.flagged.length > 0)).toBe(true)
    expect(results.some(r => r.counts.excluded['same-seller'] > 0)).toBe(true)
  })
})

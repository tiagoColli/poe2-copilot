import { describe, expect, test } from 'vitest'
import type { CurrencyRates, Listing, ListingSearch } from '../trade/index.ts'
import { estimatePrice } from './estimate.ts'
import { DEFAULT_ESTIMATE_OPTIONS } from './options.ts'
import { nearestRank } from './percentile.ts'
import { NOW, RATES } from './test-cases.ts'
import type { EstimateResult } from './types.ts'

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

interface Generated {
  readonly search: ListingSearch
  readonly rates: CurrencyRates
}

/** Small integer prices in mixed currencies: equal prices and repeat sellers are common. */
function tiesSearch(pick: (n: number) => number): ListingSearch {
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
    mods: [],
  }))
  return { total: pick(60), instantBuyout: pick(4) !== 0, listings }
}

/** A market around one price, sometimes with a few bait listings under it. */
function marketSearch(pick: (n: number) => number): ListingSearch {
  const base = 20 + pick(61)
  const real = pick(41)
  const bait = pick(3) === 0 ? pick(7) : 0
  const maxAge = pick(3) === 0 ? 73 : 21
  const listings: Listing[] = Array.from({ length: real + bait }, (_, i) => ({
    id: `id${String(i)}`,
    price: {
      amount:
        i < bait
          ? Math.max(1, Math.round((base * (2 + pick(29))) / 100))
          : Math.round(base * (80 + pick(41))) / 100,
      currency: 'exalted',
    },
    seller: { account: `S${String(pick(45))}`, status: 'online' },
    indexedAt: new Date(NOW.getTime() - pick(maxAge) * 3_600_000),
    method: 'psapi',
    mods: [],
  }))
  return { total: pick(121), instantBuyout: pick(5) !== 0, listings }
}

function generate(seed: number): Generated {
  const random = seeded(seed)
  const pick = (n: number) => Math.floor(random() * n)
  const search = seed % 2 === 0 ? tiesSearch(pick) : marketSearch(pick)
  return { search, rates: pick(20) === 0 ? {} : RATES }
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

const cases = Array.from({ length: 500 }, (_, i) => generate(i + 1))
const run = ({ search, rates }: Generated) => estimatePrice(search, rates, NOW)
const isNoRates = (result: EstimateResult) =>
  !result.ok && result.reason.code === 'no-rates'

/** Fewer flagged than the cap, with an unflagged listing that had listings above it. */
function stoppedByRule(result: EstimateResult): boolean {
  const kept = result.used.length + result.flagged.length
  return result.used.length > 1 && result.flagged.length < Math.floor(kept / 3)
}

describe('invariants over 500 seeded searches', () => {
  test('IV1: every listing is used, flagged or excluded, exactly once', () => {
    for (const generated of cases) {
      const result = run(generated)
      const { counts, used, flagged } = result
      const ids = [...used, ...flagged].map(entry => entry.id)
      const inputIds = new Set(generated.search.listings.map(l => l.id))
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids.every(id => inputIds.has(id))).toBe(true)
      expect(used).toHaveLength(counts.used)
      expect(flagged).toHaveLength(counts.flagged)
      if (isNoRates(result)) {
        expect(ids).toEqual([])
        continue
      }
      const excluded = Object.values(counts.excluded).reduce((a, b) => a + b, 0)
      expect(counts.used + counts.flagged + excluded).toBe(counts.fetched)
    }
  })

  test('IV2: prices are real asking prices and ordered', () => {
    for (const generated of cases) {
      const result = run(generated)
      if (result.ok) {
        expect(result.withFlagged !== undefined).toBe(result.flagged.length > 0)
        const values = result.used.map(u => u.priceExalted)
        expect(result.quickSell).toBeLessThanOrEqual(result.patient)
        expect(values).toContain(result.quickSell)
        expect(values).toContain(result.patient)
      } else if (result.withFlagged !== undefined) {
        expect(result.flagged.length).toBeGreaterThan(0)
      }
    }
  })

  test('IV3: the same listings in any order give the same result', () => {
    for (const [i, generated] of cases.entries()) {
      const expected = run(generated)
      for (let k = 0; k < 5; k++) {
        const listings = shuffled(generated.search.listings, i * 10 + k)
        expect(
          run({ ...generated, search: { ...generated.search, listings } }),
        ).toEqual(expected)
      }
    }
  })

  test('IV4: at most a third is flagged, each below the ratio of its median, and the scan stops only at a listing that is not', () => {
    const ratio = DEFAULT_ESTIMATE_OPTIONS.flagRatio
    for (const generated of cases) {
      const result = run(generated)
      const kept = result.used.length + result.flagged.length
      expect(result.flagged.length).toBeLessThanOrEqual(Math.floor(kept / 3))
      for (const f of result.flagged) {
        expect(f.priceExalted).toBeLessThan(ratio * f.comparedWith)
      }
      const [first, ...above] = result.used
      if (stoppedByRule(result) && first !== undefined) {
        const median = nearestRank(
          above.map(u => u.priceExalted),
          0.5,
        )
        expect(first.priceExalted).toBeGreaterThanOrEqual(ratio * median)
      }
    }
  })

  test('the generator reaches the interesting cases', () => {
    const results = cases.map(run)
    const count = (check: (result: EstimateResult) => boolean) =>
      results.filter(check).length
    expect(count(r => r.ok)).toBeGreaterThanOrEqual(100)
    expect(
      count(r => r.ok && r.confidence.level === 'high'),
    ).toBeGreaterThanOrEqual(20)
    expect(
      count(r => !r.ok && r.reason.code === 'too-few-listings'),
    ).toBeGreaterThanOrEqual(20)
    expect(count(isNoRates)).toBeGreaterThanOrEqual(10)
    expect(count(r => r.flagged.length > 0)).toBeGreaterThanOrEqual(50)
    expect(
      count(r => r.flagged.length > 0 && stoppedByRule(r)),
    ).toBeGreaterThanOrEqual(20)
    expect(count(stoppedByRule)).toBeGreaterThanOrEqual(100)
    expect(
      count(r => r.counts.excluded['same-seller'] > 0),
    ).toBeGreaterThanOrEqual(100)
  })
})

import type { CurrencyRates, Listing, ListingSearch } from '../trade/index.ts'
import type {
  AdviceCode,
  AdviceReasonCode,
  ConfidenceCode,
  ExclusionReason,
} from './types.ts'

export const NOW = new Date('2026-12-07T12:00:00Z')
export const RATES: CurrencyRates = { divine: 100, chaos: 0.25 }

const HOUR_MS = 60 * 60 * 1000

export function listing(
  id: string,
  account: string,
  amount: number,
  currency = 'exalted',
  ageHours = 1,
): Listing {
  return {
    id,
    price: { amount, currency },
    seller: { account, status: 'online' },
    indexedAt: new Date(NOW.getTime() - ageHours * HOUR_MS),
    method: 'psapi',
    mods: [],
  }
}

/** One listing per value, each by its own seller, priced in exalted. */
export function listingsOf(values: readonly number[], ageHours = 1): Listing[] {
  return values.map((value, i) =>
    listing(
      `l${String(i).padStart(2, '0')}`,
      `S${String(i)}`,
      value,
      'exalted',
      ageHours,
    ),
  )
}

export function searchOf(
  listings: readonly Listing[],
  total = 40,
  instantBuyout = true,
): ListingSearch {
  return { total, instantBuyout, listings }
}

export interface ExpectedEstimate {
  readonly ok: boolean
  readonly code?: string
  readonly quickSell?: number
  readonly patient?: number
  readonly level?: string
  readonly reasons?: readonly ConfidenceCode[]
  readonly used: number
  readonly flagged: number
  readonly withFlagged?: readonly [number, number]
  readonly excluded?: Readonly<Record<ExclusionReason, number>>
  readonly flaggedAgainst?: readonly number[]
  readonly usedIds?: readonly string[]
}

export interface SharedCase {
  readonly name: string
  readonly search: ListingSearch
  readonly estimate: ExpectedEstimate
  readonly advice: {
    readonly code: AdviceCode
    readonly price?: number
    readonly reason: AdviceReasonCode
  }
}

export const BAIT = [2, 3, 40, 42, 45, 47, 50]

export const AC6_CASES: readonly SharedCase[] = [
  {
    name: 'no listings',
    search: searchOf([], 0),
    estimate: { ok: false, code: 'no-listings', used: 0, flagged: 0 },
    advice: { code: 'cannot-tell', reason: 'no-listings' },
  },
  {
    name: 'one listing',
    search: searchOf(listingsOf([40]), 1),
    estimate: { ok: false, code: 'too-few-listings', used: 1, flagged: 0 },
    advice: { code: 'cannot-tell', reason: 'too-few-listings' },
  },
  {
    name: 'all the same price',
    search: searchOf(listingsOf([30, 30, 30, 30, 30, 30])),
    estimate: {
      ok: true,
      quickSell: 30,
      patient: 30,
      level: 'medium',
      reasons: ['few-listings'],
      used: 6,
      flagged: 0,
    },
    advice: { code: 'sell-now', price: 30, reason: 'small-spread' },
  },
  {
    name: 'bait at the bottom',
    search: searchOf(listingsOf(BAIT), 60),
    estimate: {
      ok: true,
      quickSell: 42,
      patient: 45,
      level: 'medium',
      reasons: ['few-listings'],
      used: 5,
      flagged: 2,
      withFlagged: [3, 42],
      flaggedAgainst: [42, 45],
    },
    advice: { code: 'sell-now', price: 42, reason: 'small-spread' },
  },
  {
    name: 'one seller with many listings',
    search: searchOf(
      [
        listing('a1', 'A', 20),
        listing('a2', 'A', 22),
        listing('a3', 'A', 24),
        listing('a4', 'A', 26),
        listing('b1', 'B', 30),
        listing('c1', 'C', 32),
        listing('d1', 'D', 34),
      ],
      30,
    ),
    estimate: {
      ok: true,
      quickSell: 20,
      patient: 30,
      level: 'low',
      reasons: ['few-listings'],
      used: 4,
      flagged: 0,
      excluded: { 'no-price': 0, 'unknown-currency': 0, 'same-seller': 3 },
      usedIds: ['a1', 'b1', 'c1', 'd1'],
    },
    advice: { code: 'cannot-tell', reason: 'low-confidence' },
  },
  {
    name: 'mixed currencies',
    search: searchOf(
      [
        listing('c', 'C', 200, 'chaos'),
        listing('b', 'B', 45),
        listing('a', 'A', 0.5, 'divine'),
        listing('d', 'D', 55),
        listing('e', 'E', 0.6, 'divine'),
      ],
      30,
    ),
    estimate: {
      ok: true,
      quickSell: 50,
      patient: 50,
      level: 'medium',
      reasons: ['few-listings'],
      used: 5,
      flagged: 0,
      usedIds: ['b', 'a', 'c', 'd', 'e'],
    },
    advice: { code: 'sell-now', price: 50, reason: 'small-spread' },
  },
]

export const EXTRA_CASES: readonly SharedCase[] = [
  {
    name: 'wide spread',
    search: searchOf(listingsOf([20, 22, 30, 32, 34, 36])),
    estimate: {
      ok: true,
      quickSell: 22,
      patient: 30,
      level: 'medium',
      reasons: ['few-listings'],
      used: 6,
      flagged: 0,
    },
    advice: { code: 'list-and-wait', price: 30, reason: 'wide-spread' },
  },
  {
    name: 'cheap',
    search: searchOf(listingsOf([0.5, 0.6, 0.7, 0.8, 0.9, 1.0])),
    estimate: {
      ok: true,
      quickSell: 0.6,
      patient: 0.7,
      level: 'medium',
      reasons: ['few-listings'],
      used: 6,
      flagged: 0,
    },
    advice: { code: 'not-worth-listing', reason: 'below-min-worth' },
  },
]

export const ALL_CASES: readonly SharedCase[] = [...AC6_CASES, ...EXTRA_CASES]

import type { CurrencyRates, ListingSearch } from '../trade/index.ts'
import { confidenceOf } from './confidence.ts'
import { toExalted } from './convert.ts'
import { flagBait } from './flag.ts'
import { readEstimateOptions, type EstimateOptions } from './options.ts'
import { nearestRank } from './percentile.ts'
import { onePerSeller, type PricedListing } from './sellers.ts'
import type {
  EstimateCounts,
  EstimatePrices,
  EstimateReason,
  EstimateResult,
  ExclusionReason,
  FlaggedListing,
  NoEstimateCode,
  UsedListing,
} from './types.ts'

const HOUR_MS = 60 * 60 * 1000

const NO_ESTIMATE_MESSAGES: Record<NoEstimateCode, string> = {
  'no-listings': 'There are no priced listings to estimate from.',
  'too-few-listings': 'Too few listings are left to estimate a price.',
  'no-rates': 'There are no currency rates to convert prices with.',
}

function timeOf(date: Date, what: string): number {
  const time = date.getTime()
  if (Number.isNaN(time)) {
    throw new RangeError(`${what} is an invalid date`)
  }
  return time
}

function pricesOf(values: readonly number[]): EstimatePrices {
  return {
    quickSell: nearestRank(values, 0.25),
    patient: nearestRank(values, 0.5),
  }
}

function noEstimate(
  code: NoEstimateCode,
  counts: EstimateCounts,
  extra: {
    readonly used?: readonly UsedListing[]
    readonly flagged?: readonly FlaggedListing[]
    readonly withFlagged?: EstimatePrices
  } = {},
): EstimateResult {
  const reason: EstimateReason<NoEstimateCode> = {
    code,
    message: NO_ESTIMATE_MESSAGES[code],
  }
  return {
    ok: false,
    reason,
    ...(extra.withFlagged === undefined
      ? {}
      : { withFlagged: extra.withFlagged }),
    used: extra.used ?? [],
    flagged: extra.flagged ?? [],
    counts,
  }
}

/**
 * A price range for a search's listings, in exalted: quick-sell is the p25 and
 * patient the median of the listings left after one-per-seller and the bait
 * flags. Pure: time comes from `now` and each listing's `indexedAt`.
 */
export function estimatePrice(
  search: ListingSearch,
  rates: CurrencyRates,
  now: Date,
  options: Partial<EstimateOptions> = {},
): EstimateResult {
  const opts = readEstimateOptions(options)
  const nowMs = timeOf(now, 'now')
  for (const listing of search.listings) {
    timeOf(listing.indexedAt, `indexedAt of listing ${listing.id}`)
  }

  const fetched = search.listings.length
  const total =
    Number.isFinite(search.total) && search.total >= fetched
      ? search.total
      : fetched
  const excluded: Record<ExclusionReason, number> = {
    'no-price': 0,
    'unknown-currency': 0,
    'same-seller': 0,
  }
  const counts = (used: number, flagged: number): EstimateCounts => ({
    fetched,
    total,
    used,
    flagged,
    excluded: { ...excluded },
  })

  if (fetched === 0) {
    return noEstimate('no-listings', counts(0, 0))
  }
  if (Object.keys(rates).length === 0) {
    return noEstimate('no-rates', counts(0, 0))
  }

  const priced: PricedListing[] = []
  for (const listing of search.listings) {
    const converted = toExalted(listing, rates)
    if ('excluded' in converted) {
      excluded[converted.excluded] += 1
    } else {
      priced.push({ listing, value: converted.value })
    }
  }
  const { kept, sameSeller } = onePerSeller(priced)
  excluded['same-seller'] = sameSeller
  if (kept.length === 0) {
    return noEstimate('no-listings', counts(0, 0))
  }

  const flagged = flagBait(
    kept.map(entry => ({ id: entry.listing.id, value: entry.value })),
    opts.flagRatio,
  )
  const unflagged = kept.slice(flagged.length)
  const used: UsedListing[] = unflagged.map(entry => ({
    id: entry.listing.id,
    priceExalted: entry.value,
  }))
  const resultCounts = counts(used.length, flagged.length)
  const withFlagged =
    flagged.length > 0 && kept.length >= opts.minListings
      ? pricesOf(kept.map(entry => entry.value))
      : undefined

  if (used.length < opts.minListings) {
    return noEstimate('too-few-listings', resultCounts, {
      used,
      flagged,
      ...(withFlagged === undefined ? {} : { withFlagged }),
    })
  }

  const prices = pricesOf(used.map(entry => entry.priceExalted))
  const confidence = confidenceOf(
    {
      used: used.length,
      total,
      agesHours: unflagged.map(entry =>
        Math.max(0, (nowMs - entry.listing.indexedAt.getTime()) / HOUR_MS),
      ),
      instantBuyout: search.instantBuyout,
    },
    opts,
  )
  return {
    ok: true,
    quickSell: prices.quickSell,
    patient: prices.patient,
    ...(withFlagged === undefined ? {} : { withFlagged }),
    confidence,
    used,
    flagged,
    counts: resultCounts,
  }
}

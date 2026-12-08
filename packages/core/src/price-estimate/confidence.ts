import type { EstimateOptions } from './options.ts'
import { nearestRank } from './percentile.ts'
import type {
  ConfidenceCode,
  EstimateConfidence,
  EstimateReason,
} from './types.ts'

export interface ConfidenceInput {
  /** Listings in the main estimate. */
  readonly used: number
  /** The search's total. */
  readonly total: number
  /** Age in hours of each used listing. */
  readonly agesHours: readonly number[]
  readonly instantBuyout: boolean
}

const LEVELS: readonly EstimateConfidence[] = ['low', 'medium', 'high']

export function confidenceOf(
  input: ConfidenceInput,
  options: EstimateOptions,
): {
  readonly level: EstimateConfidence
  readonly reasons: EstimateReason<ConfidenceCode>[]
} {
  const reasons: EstimateReason<ConfidenceCode>[] = []
  let index =
    input.used >= options.highListings
      ? 2
      : input.used >= options.mediumListings
        ? 1
        : 0
  if (index < 2 && input.used < options.highListings) {
    reasons.push({
      code: 'few-listings',
      message: `Only ${String(input.used)} listings in the estimate.`,
    })
  }
  const lower = (reason: EstimateReason<ConfidenceCode>) => {
    reasons.push(reason)
    index = Math.max(0, index - 1)
  }
  if (input.total < options.thinMarketTotal) {
    lower({
      code: 'thin-market',
      message: `The search found only ${String(input.total)} listings in all.`,
    })
  }
  if (
    input.agesHours.length > 0 &&
    nearestRank(
      [...input.agesHours].sort((a, b) => a - b),
      0.5,
    ) > options.maxMedianAgeHours
  ) {
    lower({
      code: 'old-listings',
      message: `The listings used are older than ${String(options.maxMedianAgeHours)} hours.`,
    })
  }
  if (!input.instantBuyout) {
    lower({
      code: 'not-instant-buyout',
      message: 'The search was not for instant buyout.',
    })
  }
  return { level: LEVELS[index] ?? 'low', reasons }
}

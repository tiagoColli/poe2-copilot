import type { EstimateConfidence } from '@poe2/core'
import { MARKET_THRESHOLDS, type MarketThresholds } from './thresholds.ts'

export type ConfidenceBasis =
  'value-traded-ex' | 'listings' | 'exalted-value-hour'

const LEVELS = {
  'value-traded-ex': 'ninjaExchangeValueEx',
  listings: 'ninjaUniqueListings',
  'exalted-value-hour': 'gggValueEx',
} as const

/**
 * Confidence in a price from what backs it. One unit (or listing) behind the
 * price is low at any value; a non-finite amount is low.
 */
export function confidenceOf(
  basis: ConfidenceBasis,
  amount: number,
  {
    units,
    thresholds = MARKET_THRESHOLDS,
  }: { units?: number; thresholds?: MarketThresholds } = {},
): EstimateConfidence {
  const { medium, high } = thresholds[LEVELS[basis]]
  if (!Number.isFinite(amount) || (units !== undefined && units <= 1)) {
    return 'low'
  }
  if (amount < medium) return 'low'
  return amount < high ? 'medium' : 'high'
}

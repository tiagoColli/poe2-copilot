import type { RateSource } from './types.ts'

/** An amount below `medium` is low confidence, from `high` up it is high. */
export type ConfidenceLevels = {
  readonly medium: number
  readonly high: number
}

export type MarketThresholds = {
  /** The first source here that has a div/ex rate is the reference. */
  readonly referenceOrder: readonly RateSource[]
  /** A source is flagged when its rate is more than this fraction from the reference. */
  readonly disagreement: number
  /** poe.ninja exchange line: exalted value traded in the window. */
  readonly ninjaExchangeValueEx: ConfidenceLevels
  /** poe.ninja unique line: listings behind the price. */
  readonly ninjaUniqueListings: ConfidenceLevels
  /** GGG item: exalted value traded in the hour. */
  readonly gggValueEx: ConfidenceLevels
}

export const MARKET_THRESHOLDS = {
  referenceOrder: ['poe-ninja', 'ggg', 'poe2scout'],
  disagreement: 0.25,
  ninjaExchangeValueEx: { medium: 100, high: 5000 },
  ninjaUniqueListings: { medium: 10, high: 100 },
  gggValueEx: { medium: 700, high: 20000 },
} as const satisfies MarketThresholds

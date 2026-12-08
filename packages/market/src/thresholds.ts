import type { RateSource } from './types.ts'

export type MarketThresholds = {
  /** The first source here that has a div/ex rate is the reference. */
  readonly referenceOrder: readonly RateSource[]
  /** A source is flagged when its rate is more than this fraction from the reference. */
  readonly disagreement: number
}

export const MARKET_THRESHOLDS = {
  referenceOrder: ['poe-ninja', 'ggg', 'poe2scout'],
  disagreement: 0.25,
} as const satisfies MarketThresholds

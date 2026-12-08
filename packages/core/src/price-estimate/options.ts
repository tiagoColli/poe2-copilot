import type { EstimateConfidence } from './types.ts'

export interface EstimateOptions {
  /** A listing is bait when below this fraction of the median above it. */
  readonly flagRatio: number
  readonly minListings: number
  readonly mediumListings: number
  readonly highListings: number
  readonly thinMarketTotal: number
  readonly maxMedianAgeHours: number
}

export interface AdviceOptions {
  readonly minConfidence: EstimateConfidence
  readonly minWorthExalted: number
  readonly waitGain: number
}

export const DEFAULT_ESTIMATE_OPTIONS: EstimateOptions = {
  flagRatio: 0.5,
  minListings: 3,
  mediumListings: 5,
  highListings: 10,
  thinMarketTotal: 20,
  maxMedianAgeHours: 24,
}

export const DEFAULT_ADVICE_OPTIONS: AdviceOptions = {
  minConfidence: 'medium',
  minWorthExalted: 1,
  waitGain: 0.25,
}

const LEVELS: readonly string[] = ['low', 'medium', 'high']

function bad(name: string, value: unknown): never {
  throw new RangeError(`${name} is invalid: ${String(value)}`)
}

function atLeastZero(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    bad(name, value)
  }
}

function count(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    bad(name, value)
  }
}

export function readEstimateOptions(
  options: Partial<EstimateOptions> = {},
): EstimateOptions {
  const merged = { ...DEFAULT_ESTIMATE_OPTIONS, ...options }
  if (
    !Number.isFinite(merged.flagRatio) ||
    merged.flagRatio <= 0 ||
    merged.flagRatio > 1
  ) {
    bad('flagRatio', merged.flagRatio)
  }
  count('minListings', merged.minListings)
  count('mediumListings', merged.mediumListings)
  count('highListings', merged.highListings)
  if (merged.mediumListings > merged.highListings) {
    bad('mediumListings', merged.mediumListings)
  }
  atLeastZero('thinMarketTotal', merged.thinMarketTotal)
  atLeastZero('maxMedianAgeHours', merged.maxMedianAgeHours)
  return merged
}

export function readAdviceOptions(
  options: Partial<AdviceOptions> = {},
): AdviceOptions {
  const merged = { ...DEFAULT_ADVICE_OPTIONS, ...options }
  if (!LEVELS.includes(merged.minConfidence)) {
    bad('minConfidence', merged.minConfidence)
  }
  atLeastZero('minWorthExalted', merged.minWorthExalted)
  atLeastZero('waitGain', merged.waitGain)
  return merged
}

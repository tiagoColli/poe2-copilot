export type ExclusionReason = 'no-price' | 'unknown-currency' | 'same-seller'
export type NoEstimateCode = 'no-listings' | 'too-few-listings' | 'no-rates'
export type ConfidenceCode =
  'few-listings' | 'thin-market' | 'old-listings' | 'not-instant-buyout'
export type EstimateConfidence = 'low' | 'medium' | 'high'
export type AdviceCode =
  'sell-now' | 'list-and-wait' | 'not-worth-listing' | 'cannot-tell'
export type AdviceReasonCode =
  | NoEstimateCode
  | 'below-min-worth'
  | 'low-confidence'
  | 'small-spread'
  | 'wide-spread'

export interface EstimateReason<Code extends string = string> {
  readonly code: Code
  readonly message: string
}

export interface EstimateCounts {
  /** Listings passed in. */
  readonly fetched: number
  /** The search's total, or the listings passed in when that is smaller or not a number. */
  readonly total: number
  /** Listings in the main estimate (unflagged, one per seller). */
  readonly used: number
  readonly flagged: number
  readonly excluded: Readonly<Record<ExclusionReason, number>>
}

export interface UsedListing {
  readonly id: string
  readonly priceExalted: number
}

export interface FlaggedListing {
  readonly id: string
  readonly priceExalted: number
  /** The median, in exalted, of every listing above it. */
  readonly comparedWith: number
}

export interface EstimatePrices {
  readonly quickSell: number
  readonly patient: number
}

export type EstimateResult =
  | {
      readonly ok: true
      /** p25 in exalted. */
      readonly quickSell: number
      /** Median in exalted. */
      readonly patient: number
      readonly withFlagged?: EstimatePrices
      readonly confidence: {
        readonly level: EstimateConfidence
        readonly reasons: readonly EstimateReason<ConfidenceCode>[]
      }
      readonly used: readonly UsedListing[]
      readonly flagged: readonly FlaggedListing[]
      readonly counts: EstimateCounts
    }
  | {
      readonly ok: false
      readonly reason: EstimateReason<NoEstimateCode>
      readonly withFlagged?: EstimatePrices
      readonly used: readonly UsedListing[]
      readonly flagged: readonly FlaggedListing[]
      readonly counts: EstimateCounts
    }

export interface SaleAdvice {
  readonly code: AdviceCode
  /** Exalted: quick-sell for sell-now, patient for list-and-wait. */
  readonly price?: number
  readonly reason: EstimateReason<AdviceReasonCode>
}

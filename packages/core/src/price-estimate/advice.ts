import { readAdviceOptions, type AdviceOptions } from './options.ts'
import type {
  AdviceReasonCode,
  EstimateConfidence,
  EstimateReason,
  EstimateResult,
  SaleAdvice,
} from './types.ts'

const RANK: Record<EstimateConfidence, number> = { low: 0, medium: 1, high: 2 }

function reason(
  code: AdviceReasonCode,
  message: string,
): EstimateReason<AdviceReasonCode> {
  return { code, message }
}

/**
 * What to do with an item, from its estimate. The first matching rule wins;
 * the prices that include flagged listings are never used.
 */
export function adviseSale(
  result: EstimateResult,
  options: Partial<AdviceOptions> = {},
): SaleAdvice {
  const opts = readAdviceOptions(options)
  if (!result.ok) {
    return { code: 'cannot-tell', reason: result.reason }
  }
  if (result.patient < opts.minWorthExalted) {
    return {
      code: 'not-worth-listing',
      reason: reason(
        'below-min-worth',
        `The usual price is under ${String(opts.minWorthExalted)} exalted.`,
      ),
    }
  }
  if (RANK[result.confidence.level] < RANK[opts.minConfidence]) {
    return {
      code: 'cannot-tell',
      reason: reason(
        'low-confidence',
        'Too little market data to advise on this item.',
      ),
    }
  }
  if (result.patient / result.quickSell - 1 < opts.waitGain) {
    return {
      code: 'sell-now',
      price: result.quickSell,
      reason: reason(
        'small-spread',
        'Waiting would gain little over the quick-sell price.',
      ),
    }
  }
  return {
    code: 'list-and-wait',
    price: result.patient,
    reason: reason(
      'wide-spread',
      'The usual price is well above the quick-sell price.',
    ),
  }
}

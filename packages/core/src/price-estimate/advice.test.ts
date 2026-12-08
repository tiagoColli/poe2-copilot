import { describe, expect, test } from 'vitest'
import { adviseSale } from './advice.ts'
import { estimatePrice } from './estimate.ts'
import { ALL_CASES, NOW, RATES } from './test-cases.ts'
import type {
  EstimateConfidence,
  EstimateResult,
  NoEstimateCode,
} from './types.ts'

function ok(
  quickSell: number,
  patient: number,
  level: EstimateConfidence = 'medium',
): EstimateResult {
  return {
    ok: true,
    quickSell,
    patient,
    confidence: { level, reasons: [] },
    used: [],
    flagged: [],
    counts: {
      fetched: 0,
      total: 0,
      used: 0,
      flagged: 0,
      excluded: { 'no-price': 0, 'unknown-currency': 0, 'same-seller': 0 },
    },
  }
}

function none(code: NoEstimateCode): EstimateResult {
  return {
    ok: false,
    reason: { code, message: code },
    ...(code === 'too-few-listings'
      ? { withFlagged: { quickSell: 2, patient: 40 } }
      : {}),
    used: [],
    flagged: [],
    counts: ok(1, 1).counts,
  }
}

const summary = (r: EstimateResult, options = {}) => {
  const advice = adviseSale(r, options)
  return [advice.code, advice.price, advice.reason.code]
}

describe('AD1–AD13: first matching rule wins, thresholds come from the options', () => {
  test('AD1–AD3: no estimate is cannot-tell with the estimate reason', () => {
    for (const code of [
      'no-listings',
      'too-few-listings',
      'no-rates',
    ] as const) {
      expect(summary(none(code))).toEqual(['cannot-tell', undefined, code])
    }
  })
  test('AD4: below the minimum worth', () => {
    expect(summary(ok(0.5, 0.7, 'high'))).toEqual([
      'not-worth-listing',
      undefined,
      'below-min-worth',
    ])
  })
  test('AD5: worth is checked before confidence', () => {
    expect(summary(ok(0.5, 0.7, 'low'))[0]).toBe('not-worth-listing')
  })
  test('AD6: a patient price of exactly the minimum is worth listing', () => {
    expect(summary(ok(1, 1))).toEqual(['sell-now', 1, 'small-spread'])
  })
  test('AD7', () => {
    expect(summary(ok(42, 45))).toEqual(['sell-now', 42, 'small-spread'])
  })
  test('AD8: low confidence', () => {
    expect(summary(ok(42, 45, 'low'))).toEqual([
      'cannot-tell',
      undefined,
      'low-confidence',
    ])
  })
  test('AD9: a gain of exactly waitGain waits', () => {
    expect(summary(ok(20, 25))).toEqual(['list-and-wait', 25, 'wide-spread'])
  })
  test('AD10', () => {
    expect(summary(ok(22, 30, 'high'))).toEqual([
      'list-and-wait',
      30,
      'wide-spread',
    ])
  })
  test('AD11: minConfidence is an option', () => {
    expect(summary(ok(42, 45, 'low'), { minConfidence: 'low' })).toEqual([
      'sell-now',
      42,
      'small-spread',
    ])
  })
  test('AD12: waitGain and minWorthExalted are options', () => {
    expect(summary(ok(22, 30, 'high'), { waitGain: 0.5 })[0]).toBe('sell-now')
    expect(summary(ok(42, 45), { minWorthExalted: 50 })[0]).toBe(
      'not-worth-listing',
    )
  })
  test('AD13: equal prices sell now', () => {
    expect(summary(ok(30, 30))).toEqual(['sell-now', 30, 'small-spread'])
  })
  test('withFlagged is never used', () => {
    const result = { ...ok(42, 45), withFlagged: { quickSell: 3, patient: 42 } }
    expect(adviseSale(result).price).toBe(42)
  })
  test('a bad option throws RangeError', () => {
    expect(() => adviseSale(ok(1, 1), { waitGain: -1 })).toThrow(RangeError)
  })
})

describe('the shared cases', () => {
  test.each(ALL_CASES)(
    'AC6 and extra cases: $name gives its expected advice',
    c => {
      const advice = adviseSale(estimatePrice(c.search, RATES, NOW))
      expect(advice.code).toBe(c.advice.code)
      expect(advice.price).toBe(c.advice.price)
      expect(advice.reason.code).toBe(c.advice.reason)
    },
  )
})

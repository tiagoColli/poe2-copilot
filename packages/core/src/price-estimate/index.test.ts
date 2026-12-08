import { expect, test } from 'vitest'
import {
  adviseSale,
  DEFAULT_ADVICE_OPTIONS,
  DEFAULT_ESTIMATE_OPTIONS,
  estimatePrice,
} from '../index.ts'

test('estimatePrice, adviseSale and the defaults are exported from @poe2/core', () => {
  const result = estimatePrice(
    { total: 0, instantBuyout: true, listings: [] },
    { divine: 100 },
    new Date('2026-12-07T12:00:00Z'),
  )
  expect(result.ok).toBe(false)
  expect(adviseSale(result).code).toBe('cannot-tell')
  expect(DEFAULT_ESTIMATE_OPTIONS.minListings).toBe(3)
  expect(DEFAULT_ADVICE_OPTIONS.minConfidence).toBe('medium')
})

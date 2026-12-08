import { describe, expect, test } from 'vitest'
import { confidenceOf } from './confidence.ts'
import { MARKET_THRESHOLDS } from './thresholds.ts'

describe('confidenceOf', () => {
  test.each([
    [0, 'low'],
    [99.99, 'low'],
    [100, 'medium'],
    [4999.99, 'medium'],
    [5000, 'high'],
    [1e9, 'high'],
  ] as const)('exchange value traded: %s is %s', (amount, level) => {
    expect(confidenceOf('value-traded-ex', amount)).toBe(level)
  })

  test.each([
    [0, 'low'],
    [1, 'low'],
    [9, 'low'],
    [10, 'medium'],
    [99, 'medium'],
    [100, 'high'],
    [10_000, 'high'],
  ] as const)('unique listings: %s is %s', (amount, level) => {
    expect(confidenceOf('listings', amount)).toBe(level)
  })

  test.each([
    [699, 'low'],
    [700, 'medium'],
    [19_999, 'medium'],
    [20_000, 'high'],
  ] as const)('GGG value: %s is %s with 5 units traded', (amount, level) => {
    expect(confidenceOf('exalted-value-hour', amount, { units: 5 })).toBe(level)
  })

  test('1 unit traded is low at any value', () => {
    expect(confidenceOf('exalted-value-hour', 1e6, { units: 1 })).toBe('low')
    expect(confidenceOf('exalted-value-hour', 1e6, { units: 0 })).toBe('low')
  })

  test.each([Number.NaN, -1, Number.POSITIVE_INFINITY])(
    'is low for the amount %s',
    amount => {
      expect(confidenceOf('value-traded-ex', amount)).toBe('low')
    },
  )

  test.each([
    ['value-traded-ex', 'ninjaExchangeValueEx'],
    ['listings', 'ninjaUniqueListings'],
    ['exalted-value-hour', 'gggValueEx'],
  ] as const)(
    'reads the medium and high levels of %s from the thresholds it is given',
    (basis, group) => {
      const thresholds = {
        ...MARKET_THRESHOLDS,
        [group]: { medium: 2, high: 3 },
      }
      const level = (amount: number) =>
        confidenceOf(basis, amount, { units: 5, thresholds })
      expect([level(1.99), level(2), level(2.99), level(3)]).toEqual([
        'low',
        'medium',
        'medium',
        'high',
      ])
    },
  )

  test('one listing or unit is low even when the thresholds would rate it higher', () => {
    const thresholds = {
      ...MARKET_THRESHOLDS,
      ninjaUniqueListings: { medium: 0, high: 1 },
    }
    expect(confidenceOf('listings', 1, { units: 1, thresholds })).toBe('low')
    expect(confidenceOf('listings', 2, { units: 2, thresholds })).toBe('high')
  })
})

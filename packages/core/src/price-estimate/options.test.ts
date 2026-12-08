import { describe, expect, test } from 'vitest'
import {
  DEFAULT_ADVICE_OPTIONS,
  DEFAULT_ESTIMATE_OPTIONS,
  readAdviceOptions,
  readEstimateOptions,
} from './options.ts'

describe('readEstimateOptions', () => {
  test('O1: none or {} gives the defaults', () => {
    expect(readEstimateOptions()).toEqual(DEFAULT_ESTIMATE_OPTIONS)
    expect(readEstimateOptions({})).toEqual(DEFAULT_ESTIMATE_OPTIONS)
  })

  test('O2: a given option replaces its default only', () => {
    expect(readEstimateOptions({ flagRatio: 0.6 })).toEqual({
      ...DEFAULT_ESTIMATE_OPTIONS,
      flagRatio: 0.6,
    })
  })

  test.each([0, 1.5, Number.NaN])('O3: flagRatio %s throws', value => {
    expect(() => readEstimateOptions({ flagRatio: value })).toThrow(/flagRatio/)
  })

  test('O3: a flagRatio of 1 is allowed', () => {
    expect(readEstimateOptions({ flagRatio: 1 }).flagRatio).toBe(1)
  })

  test.each([0, 2.5, Number.NaN])('O4: minListings %s throws', value => {
    expect(() => readEstimateOptions({ minListings: value })).toThrow(
      RangeError,
    )
  })

  test('O5: mediumListings above highListings throws', () => {
    expect(() =>
      readEstimateOptions({ mediumListings: 12, highListings: 10 }),
    ).toThrow(/mediumListings/)
  })

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'O6: thinMarketTotal and maxMedianAgeHours %s throw',
    value => {
      expect(() => readEstimateOptions({ thinMarketTotal: value })).toThrow(
        RangeError,
      )
      expect(() => readEstimateOptions({ maxMedianAgeHours: value })).toThrow(
        RangeError,
      )
    },
  )

  test('O6: 0 is allowed', () => {
    const read = readEstimateOptions({
      thinMarketTotal: 0,
      maxMedianAgeHours: 0,
    })
    expect(read.thinMarketTotal).toBe(0)
    expect(read.maxMedianAgeHours).toBe(0)
  })
})

describe('readAdviceOptions', () => {
  test('O1: none gives the defaults', () => {
    expect(readAdviceOptions()).toEqual(DEFAULT_ADVICE_OPTIONS)
  })

  test('O7: bad values throw', () => {
    expect(() => readAdviceOptions({ waitGain: -0.1 })).toThrow(RangeError)
    expect(() => readAdviceOptions({ waitGain: Number.NaN })).toThrow(
      RangeError,
    )
    expect(() => readAdviceOptions({ minWorthExalted: -1 })).toThrow(RangeError)
    expect(() => readAdviceOptions({ minConfidence: 'x' as 'low' })).toThrow(
      /minConfidence/,
    )
  })

  test('O8: values are taken as given', () => {
    expect(readAdviceOptions({ minConfidence: 'low', waitGain: 0 })).toEqual({
      ...DEFAULT_ADVICE_OPTIONS,
      minConfidence: 'low',
      waitGain: 0,
    })
  })
})

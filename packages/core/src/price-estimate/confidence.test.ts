import { describe, expect, test } from 'vitest'
import { confidenceOf, type ConfidenceInput } from './confidence.ts'
import { DEFAULT_ESTIMATE_OPTIONS } from './options.ts'

function input(
  used: number,
  extra: Partial<ConfidenceInput> = {},
): ConfidenceInput {
  return {
    used,
    total: 50,
    agesHours: Array.from({ length: used }, () => 1),
    instantBuyout: true,
    ...extra,
  }
}
const ages = (old: number, of: number) =>
  Array.from({ length: of }, (_, i) => (i < old ? 48 : 1))
const run = (i: ConfidenceInput, options = DEFAULT_ESTIMATE_OPTIONS) => {
  const result = confidenceOf(i, options)
  return [result.level, result.reasons.map(r => r.code)]
}

describe('CF1–CF15: confidence from listings used, then one level lower per weak signal', () => {
  test.each([
    ['CF1', input(10), 'high', []],
    ['CF2', input(9), 'medium', ['few-listings']],
    ['CF3', input(5), 'medium', ['few-listings']],
    ['CF4', input(4), 'low', ['few-listings']],
    ['CF5', input(3), 'low', ['few-listings']],
    ['CF6', input(10, { total: 19 }), 'medium', ['thin-market']],
    ['CF7', input(10, { total: 20 }), 'high', []],
    ['CF8', input(10, { agesHours: ages(6, 10) }), 'medium', ['old-listings']],
    ['CF9', input(10, { agesHours: ages(5, 10) }), 'high', []],
    [
      'CF10',
      input(10, { agesHours: Array.from({ length: 10 }, () => 24) }),
      'high',
      [],
    ],
    [
      'CF11',
      input(10, { instantBuyout: false }),
      'medium',
      ['not-instant-buyout'],
    ],
    [
      'CF12',
      input(10, { total: 5, agesHours: ages(10, 10), instantBuyout: false }),
      'low',
      ['thin-market', 'old-listings', 'not-instant-buyout'],
    ],
    [
      'CF13',
      input(5, { instantBuyout: false }),
      'low',
      ['few-listings', 'not-instant-buyout'],
    ],
    [
      'CF14',
      input(3, { total: 5, agesHours: ages(3, 3), instantBuyout: false }),
      'low',
      ['few-listings', 'thin-market', 'old-listings', 'not-instant-buyout'],
    ],
  ])('%s', (_id, i, level, codes) => {
    expect(run(i)).toEqual([level, codes])
  })

  test('CF15: the listing thresholds are options', () => {
    expect(
      run(input(10), {
        ...DEFAULT_ESTIMATE_OPTIONS,
        highListings: 12,
        mediumListings: 8,
      }),
    ).toEqual(['medium', ['few-listings']])
  })
})

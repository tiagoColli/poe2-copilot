import { rawRegistry } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import { datasetName } from './datasets.ts'

describe('datasetName', () => {
  test('names an exchange details dataset kind:league:type:id', () => {
    expect(
      datasetName({
        kind: 'exchange-details',
        league: 'Runes of Aldur',
        type: 'Currency',
        id: 'divine-orb',
      }),
    ).toBe('exchange-details:Runes of Aldur:Currency:divine-orb')
  })

  test('a numeric unique id is written as its digits', () => {
    expect(
      datasetName({
        kind: 'unique-history',
        league: 'Forbidden Rites',
        type: 'UniqueWeapons',
        id: 753,
      }),
    ).toBe('unique-history:Forbidden Rites:UniqueWeapons:753')
  })

  test('a later daily history page carries the day it ends before', () => {
    const first = {
      kind: 'daily-history',
      league: 'HC Runes of Aldur',
      category: 'currency',
      itemId: 291,
    } as const
    expect(datasetName(first)).toBe(
      'daily-history:HC Runes of Aldur:currency:291',
    )
    expect(datasetName({ ...first, before: '2026-10-30' })).toBe(
      'daily-history:HC Runes of Aldur:currency:291:before-2026-10-30',
    )
  })

  test('the leagues list is just leagues', () => {
    expect(datasetName({ kind: 'leagues' })).toBe('leagues')
  })

  test('a poe2scout item list is items:league', () => {
    expect(datasetName({ kind: 'items', league: 'Runes of Aldur' })).toBe(
      'items:Runes of Aldur',
    )
  })

  test('the overviews are kind:league:type', () => {
    expect(
      datasetName({
        kind: 'unique-overview',
        league: 'Runes of Aldur',
        type: 'UniqueFlasks',
      }),
    ).toBe('unique-overview:Runes of Aldur:UniqueFlasks')
  })

  test.each([
    ['a part with ":"', { league: 'Runes: of Aldur' }],
    ['an empty part', { league: '' }],
    ['a part with a newline', { league: 'Runes\nof Aldur' }],
    ['an id with ":"', { id: 'a:b' }],
    ['an empty id', { id: '' }],
  ])('refuses %s', (_name, change) => {
    expect(() =>
      datasetName({
        kind: 'exchange-details',
        league: 'Runes of Aldur',
        type: 'Currency',
        id: 'divine-orb',
        ...change,
      }),
    ).toThrow(/backfill dataset/)
  })

  test('refuses a daily history before-day with ":"', () => {
    expect(() =>
      datasetName({
        kind: 'daily-history',
        league: 'X',
        category: 'currency',
        itemId: 1,
        before: '10:30',
      }),
    ).toThrow(/backfill dataset/)
  })

  test('the longest real name fits the raw store', () => {
    const name = datasetName({
      kind: 'exchange-details',
      league: 'HC Forbidden Rites',
      type: 'LineageSupportGems',
      id: 'x'.repeat(120),
    })
    expect(name.length).toBeLessThanOrEqual(512)
    expect(() => {
      rawRegistry.check('poe-ninja', name)
    }).not.toThrow()
    const page = datasetName({
      kind: 'daily-history',
      league: 'HC Forbidden Rites',
      category: 'breachcatalyst',
      itemId: 2_147_483_647,
      before: '2026-10-30',
    })
    expect(() => {
      rawRegistry.check('poe2scout', page)
    }).not.toThrow()
  })
})

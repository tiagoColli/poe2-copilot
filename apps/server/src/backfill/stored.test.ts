import { describe, expect, test } from 'vitest'
import { childIds, readStored, type ReadResult } from './stored.ts'

const bytes = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))

const CORE = {
  items: [{ id: 'divine' }, { id: 'exalted' }],
  rates: { divine: 0.0857 },
  primary: 'exalted',
}
const EXCHANGE = {
  core: CORE,
  lines: [{ id: 'divine-orb', primaryValue: 1 }],
  items: [
    { id: 'divine', detailsId: 'divine-orb', name: 'Divine Orb' },
    { id: 'chaos', detailsId: 'chaos-orb', name: 'Chaos Orb' },
  ],
}
const UNIQUES = {
  core: { items: [], rates: { divine: 0.1 } },
  lines: [{ id: 753, name: 'A' }, { id: 754 }],
}
const DAILY = (times: string[], more: boolean) => ({
  DailyStats: times.map(Time => ({ Time, Volume: 1 })),
  HasMore: more,
})

function okValue(result: ReadResult): unknown {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`)
  return result.value
}

describe('readStored', () => {
  test.each([
    [
      'an exchange overview with lines, items and rates',
      'exchange-overview',
      EXCHANGE,
    ],
    ['exchange details with no pairs', 'exchange-details', { pairs: [] }],
    ['a unique overview with lines', 'unique-overview', UNIQUES],
    ['an empty unique history', 'unique-history', []],
    [
      'a unique history with null values',
      'unique-history',
      [{ daysAgo: 1, value: null, count: null }],
    ],
    [
      'an exchange overview of a known league’s empty category',
      'exchange-overview',
      { core: CORE, lines: [], items: [] },
    ],
    [
      'a unique overview of a known league’s empty category',
      'unique-overview',
      { core: { items: [], rates: {} }, lines: [] },
    ],
    [
      'a unique overview whose core.rates is empty but has lines',
      'unique-overview',
      { core: { rates: {} }, lines: [{ id: 1 }] },
    ],
    [
      'answers with extra fields everywhere',
      'exchange-overview',
      { ...EXCHANGE, extra: 1, core: { ...CORE, more: true } },
    ],
  ])('%s is done', (_name, kind, value) => {
    expect(readStored('poe-ninja', kind, bytes(value)).ok).toBe(true)
  })

  test.each([
    ['daily history with no days and no more pages', DAILY([], false)],
    [
      'daily history with days and no more pages',
      DAILY(['2026-10-30T00:00:00'], false),
    ],
    [
      'daily history with days and more pages',
      DAILY(['2026-10-30T00:00:00'], true),
    ],
    [
      'an item list with extra fields',
      [{ ItemId: 1, CategoryApiId: 'currency', Text: 'x' }],
    ],
  ])('poe2scout %s is done', (name, value) => {
    const kind = name.startsWith('daily') ? 'daily-history' : 'items'
    expect(readStored('poe2scout', kind, bytes(value)).ok).toBe(true)
  })

  test.each([
    [
      'an exchange overview of an unknown league',
      'exchange-overview',
      {
        core: { items: [], rates: {}, primary: 'chaos' },
        lines: [],
        items: [],
      },
      'unknown league',
    ],
    [
      'an exchange overview with core items but no rates',
      'exchange-overview',
      { core: { items: CORE.items, rates: {} }, lines: [], items: [] },
      'unknown league',
    ],
    [
      'an exchange overview with rates but no core items',
      'exchange-overview',
      { core: { items: [], rates: CORE.rates }, lines: [], items: [] },
      'unknown league',
    ],
    [
      'an exchange overview with lines but no items',
      'exchange-overview',
      { core: CORE, lines: [{ id: 'x' }], items: [] },
      'lines without items',
    ],
    [
      'a Cloudflare HTML page',
      'exchange-overview',
      '<html>Just a moment…</html>',
      'not JSON',
    ],
    ['truncated JSON', 'exchange-details', '{"pairs":[{"id":', 'not JSON'],
    [
      'JSON with a UTF-8 BOM in front',
      'exchange-details',
      '﻿{"pairs":[]}',
      'not JSON',
    ],
    [
      'a unique overview without core',
      'unique-overview',
      { lines: [] },
      'unknown league',
    ],
    ['an empty poe.ninja leagues list', 'leagues', [], 'empty list'],
  ])('%s is not done', (_name, kind, value, reason) => {
    expect(readStored('poe-ninja', kind, bytes(value))).toEqual({
      ok: false,
      reason,
    })
  })

  test('JSON of the wrong shape names the failing path', () => {
    const result = readStored(
      'poe-ninja',
      'exchange-details',
      bytes({ error: 'x' }),
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toMatch(
      /^does not match its schema at pairs/,
    )
  })

  test.each([
    ['an empty leagues list', 'leagues', [], 'empty list'],
    ['an empty item list', 'items', [], 'empty list'],
  ])('poe2scout %s is not done', (_name, kind, value, reason) => {
    expect(readStored('poe2scout', kind, bytes(value))).toEqual({
      ok: false,
      reason,
    })
  })

  test('poe2scout’s "Invalid league." answer is not done', () => {
    expect(
      readStored('poe2scout', 'items', bytes('"Invalid league."')).ok,
    ).toBe(false)
  })

  test('an unknown kind is a caller mistake', () => {
    expect(() => readStored('poe2scout', 'History', bytes([]))).toThrow(
      'backfill: poe2scout has no endpoint History',
    )
  })
})

describe('childIds', () => {
  const ids = (
    source: 'poe-ninja' | 'poe2scout',
    kind: string,
    value: unknown,
    before?: string,
  ) =>
    childIds(
      source,
      kind,
      okValue(readStored(source, kind, bytes(value))),
      before,
    )

  test('exchange details ids keep their first order without repeats', () => {
    const value = {
      core: CORE,
      lines: [{}],
      items: [{ detailsId: 'a' }, { detailsId: 'b' }, { detailsId: 'a' }],
    }
    expect(ids('poe-ninja', 'exchange-overview', value)).toEqual({
      ok: true,
      ids: [{ id: 'a' }, { id: 'b' }],
      withoutId: 0,
    })
  })

  test('items without a detailsId are counted, not fetched', () => {
    const value = {
      core: CORE,
      lines: [{}],
      items: [{ detailsId: 'x' }, {}, { detailsId: '' }],
    }
    expect(ids('poe-ninja', 'exchange-overview', value)).toEqual({
      ok: true,
      ids: [{ id: 'x' }],
      withoutId: 2,
    })
  })

  test('unique line ids are strings without repeats', () => {
    const value = { core: {}, lines: [{ id: 753 }, { id: '754' }, { id: 753 }] }
    expect(ids('poe-ninja', 'unique-overview', value)).toEqual({
      ok: true,
      ids: [{ id: '753' }, { id: '754' }],
      withoutId: 0,
    })
  })

  test('three tied unique ids give one child', () => {
    const value = { core: {}, lines: [{ id: 1 }, { id: 1 }, { id: '1' }] }
    expect(ids('poe-ninja', 'unique-overview', value)).toMatchObject({
      ids: [{ id: '1' }],
    })
  })

  test('a poe2scout item listed in two categories is fetched once, under its first', () => {
    const value = [
      { ItemId: 291, CategoryApiId: 'currency' },
      { ItemId: 292, CategoryApiId: 'currency' },
      { ItemId: 291, CategoryApiId: 'omen' },
    ]
    expect(ids('poe2scout', 'items', value)).toEqual({
      ok: true,
      ids: [
        { id: '291', category: 'currency' },
        { id: '292', category: 'currency' },
      ],
      withoutId: 0,
    })
  })

  test('daily history with more pages ends the next page at its earliest day', () => {
    expect(
      ids(
        'poe2scout',
        'daily-history',
        DAILY(['2026-10-30T00:00:00', '2026-10-31T00:00:00'], true),
      ),
    ).toEqual({ ok: true, ids: [{ id: '2026-10-30' }], withoutId: 0 })
  })

  test('daily history days out of order still give the earliest', () => {
    expect(
      ids(
        'poe2scout',
        'daily-history',
        DAILY(
          ['2026-10-31T00:00:00', '2026-10-30T00:00:00', '2026-11-01T00:00:00'],
          true,
        ),
      ),
    ).toMatchObject({ ids: [{ id: '2026-10-30' }] })
  })

  test('more pages with no days is no progress', () => {
    const result = ids('poe2scout', 'daily-history', DAILY([], true))
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toMatch(/^no progress/)
  })

  test('a page whose earliest day is not before the last end day is no progress', () => {
    const result = ids(
      'poe2scout',
      'daily-history',
      DAILY(['2026-10-30T00:00:00'], true),
      '2026-10-30',
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.reason).toMatch(/^no progress/)
  })

  test.each([
    ['a month that does not exist', '9999-99-99T00:00:00'],
    ['a day that does not exist', '2026-02-30T00:00:00'],
  ])('%s is not a date, so no next page', (_name, time) => {
    const result = ids('poe2scout', 'daily-history', DAILY([time], true))
    expect(result.ok ? '' : result.reason).toMatch(/not a date/)
  })

  test('a next page before the game existed is refused', () => {
    const result = ids(
      'poe2scout',
      'daily-history',
      DAILY(['2024-12-05T00:00:00'], true),
    )
    expect(result.ok ? '' : result.reason).toMatch(/before 2024-12-06/)
  })

  test('a next page from the first day of the game is followed', () => {
    expect(
      ids('poe2scout', 'daily-history', DAILY(['2024-12-06T00:00:00'], true)),
    ).toMatchObject({ ok: true, ids: [{ id: '2024-12-06' }] })
  })

  test('no more pages means no next page', () => {
    expect(
      ids('poe2scout', 'daily-history', DAILY(['2026-10-30T00:00:00'], false)),
    ).toEqual({
      ok: true,
      ids: [],
      withoutId: 0,
    })
  })

  test('a known league’s empty exchange category has no children', () => {
    expect(
      ids('poe-ninja', 'exchange-overview', {
        core: CORE,
        lines: [],
        items: [],
      }),
    ).toEqual({ ok: true, ids: [], withoutId: 0 })
  })

  test('the leagues lists give league names', () => {
    expect(
      ids('poe-ninja', 'leagues', [
        { id: 'Runes of Aldur', name: 'Runes of Aldur' },
        { id: 'HC Runes of Aldur', name: 'HC Runes of Aldur' },
      ]),
    ).toMatchObject({
      ids: [{ id: 'Runes of Aldur' }, { id: 'HC Runes of Aldur' }],
    })
    expect(
      ids('poe2scout', 'leagues', [
        { Value: 'Runes of Aldur', IsCurrent: true },
      ]),
    ).toMatchObject({ ids: [{ id: 'Runes of Aldur' }] })
  })

  test('details and histories have no children', () => {
    expect(ids('poe-ninja', 'exchange-details', { pairs: [] })).toEqual({
      ok: true,
      ids: [],
      withoutId: 0,
    })
    expect(ids('poe-ninja', 'unique-history', [])).toMatchObject({ ids: [] })
  })
})

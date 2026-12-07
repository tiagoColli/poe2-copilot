import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createHttpClient,
  createLogger,
  defaultSources,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ZodError, type z } from 'zod'
import { DAY_PATTERN as backfillDayPattern } from './backfill.ts'
import { sourceSettings } from './define.ts'
import { SourceResponseError, SourceSchemaError } from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import {
  currentScoutLeague,
  DIVINE_ITEM_ID,
  fixturePath,
  fixturesDir,
} from './fixtures.ts'
import * as index from './index.ts'
import { replayClient, type ReplayClient } from './test-replay.ts'
import {
  categoriesResponse,
  categoryPageResponse,
  dailyHistoryResponse,
  DAY_PATTERN,
  hourlyHistoryResponse,
  itemsResponse,
  JS_DATE_MAX_EPOCH_S,
  leaguesResponse,
  poe2scout,
  snapshotHistoryResponse,
} from './poe2scout.ts'

// Real shapes from api.poe2scout.com, 2026-12-07 (league Forbidden Rites).
const league = {
  Value: 'Forbidden Rites',
  ShortName: 'forbiddenrites',
  IsCurrent: true,
  DivinePrice: 398.46997326997325,
  ChaosDivinePrice: 10.095880313051298,
  BaseCurrencyApiId: 'exalted',
  BaseCurrencyText: 'Exalted Orb',
  DefaultCurrency: { ApiId: 'exalted', RelativePrice: 1 },
}

const identity = {
  ItemId: 291,
  ApiId: 'divine',
  BaseItemTypeId: 'Metadata/Items/Currency/CurrencyModValues',
  Text: 'Divine Orb',
  CategoryApiId: 'currency',
  IconUrl: 'https://web.poecdn.com/divine.png',
}

const item = {
  ...identity,
  Name: null,
  Type: null,
  CurrentPrice: 398.46997326997325,
}

const log = (hour: number, price = 400 + hour) => ({
  Price: price,
  Time: `2026-12-07T${String(hour).padStart(2, '0')}:00:00.0000000Z`,
  Quantity: 1000 + hour,
})

const categoryItem = {
  ...identity,
  CurrencyItemId: 14,
  ItemMetadata: { name: 'Divine Orb' },
  PriceLogs: [log(3), log(2), log(1)],
  CurrentPrice: 398.5,
  CurrentQuantity: 84942,
}

const page = (items: unknown[] = [categoryItem]) => ({
  CurrentPage: 1,
  Pages: 1,
  Total: items.length,
  Items: items,
})

const hourly = (history: unknown[] = [log(3), log(2), log(1)]) => ({
  PriceHistory: history,
  HasMore: true,
})

const stat = (time: string, volume = 2605941) => ({
  Time: time,
  Open: 357.76,
  High: 535.31,
  Low: 329.78,
  Close: 444.84,
  Average: 423.92,
  Volume: volume,
})

const daily = (
  stats: unknown[] = [stat('2026-12-05'), stat('2026-12-06')],
) => ({
  DailyStats: stats,
  HasMore: false,
  BaseCurrencyApiId: 'exalted',
  BaseCurrencyText: 'Exalted Orb',
})

const snapshot = (epoch: number) => ({
  Epoch: epoch,
  MarketCap: 624289950.585708,
  Volume: 36485625.38035445,
})

const snapshots = (
  data: unknown[] = [1796670000, 1796666400, 1796662800].map(snapshot),
) => ({
  Data: data,
  Meta: { HasMore: true },
  BaseCurrencyApiId: 'exalted',
})

function without(body: object, key: string) {
  return Object.fromEntries(
    Object.entries(body).filter(([name]) => name !== key),
  )
}

function issuesOf(schema: z.ZodType, body: unknown) {
  const result = schema.safeParse(body)
  if (result.success) throw new Error('the schema accepted the body')
  return result.error.issues
}

const pathsOf = (schema: z.ZodType, body: unknown) =>
  issuesOf(schema, body).map(issue => issue.path)

function parsed<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  return schema.parse(body)
}

const withLog = (time: string) => hourly([{ ...log(1), Time: time }])
const hourOf = (time: string) =>
  parsed(hourlyHistoryResponse, withLog(time)).points[0]?.time

describe('poe2scout times', () => {
  test.each([
    [
      'T1 seven decimals and Z',
      '2026-12-07T18:10:53.1702220Z',
      '2026-12-07T18:10:53.170Z',
    ],
    ['T2 no fraction', '2026-12-07T18:00:00Z', '2026-12-07T18:00:00.000Z'],
    ['T3 offset', '2026-12-07T15:00:00-03:00', '2026-12-07T18:00:00.000Z'],
  ])('%s becomes a millisecond UTC instant', (_name, raw, expected) => {
    expect(hourOf(raw)).toBe(expected)
  })

  test.each(['2026-12-07T18:00:00', 'yesterday'])(
    'a time of %j is a schema issue at the field',
    raw => {
      expect(pathsOf(hourlyHistoryResponse, withLog(raw))).toEqual([
        ['PriceHistory', 0, 'Time'],
      ])
    },
  )

  test('a day becomes midnight UTC', () => {
    const { days } = parsed(dailyHistoryResponse, daily([stat('2026-11-02')]))
    expect(days[0]?.time).toBe('2026-11-02T00:00:00.000Z')
  })

  test.each([
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '2026-11-02T00:00:00',
  ])('a daily time of %j is a schema issue', raw => {
    expect(pathsOf(dailyHistoryResponse, daily([stat(raw)]))).toEqual([
      ['DailyStats', 0, 'Time'],
    ])
  })

  test('an epoch becomes a UTC instant', () => {
    const { snapshots: list } = parsed(
      snapshotHistoryResponse,
      snapshots([snapshot(1796670000)]),
    )
    expect(list[0]?.time).toBe('2026-12-07T19:00:00.000Z')
  })

  test('the last epoch a JS date can hold is a UTC instant', () => {
    const { snapshots: list } = parsed(
      snapshotHistoryResponse,
      snapshots([snapshot(JS_DATE_MAX_EPOCH_S)]),
    )
    expect(list[0]?.time).toBe('+275760-09-13T00:00:00.000Z')
  })

  test.each([0, -1, 1.5, '1796670000', JS_DATE_MAX_EPOCH_S + 1])(
    'an epoch of %j is a schema issue',
    raw => {
      expect(
        pathsOf(
          snapshotHistoryResponse,
          snapshots([snapshot(1796670000), { ...snapshot(1), Epoch: raw }]),
        ),
      ).toEqual([['Data', 1, 'Epoch']])
    },
  )

  test("the backfill's DAY_PATTERN is the adapter's", () => {
    expect(backfillDayPattern).toBe(DAY_PATTERN)
  })
})

describe('leagues schema', () => {
  test('a league maps Value, ShortName, IsCurrent, DivinePrice, ChaosDivinePrice and BaseCurrencyApiId', () => {
    expect(parsed(leaguesResponse, [league])).toEqual([
      {
        name: 'Forbidden Rites',
        shortName: 'forbiddenrites',
        isCurrent: true,
        divinePrice: 398.46997326997325,
        chaosDivinePrice: 10.095880313051298,
        baseCurrency: 'exalted',
      },
    ])
  })

  test('a league with BaseCurrencyApiId null has baseCurrency null', () => {
    const [result] = parsed(leaguesResponse, [
      { ...league, BaseCurrencyApiId: null },
    ])
    expect(result?.baseCurrency).toBeNull()
  })

  test('a missing BaseCurrencyApiId is a schema issue', () => {
    expect(
      pathsOf(leaguesResponse, [without(league, 'BaseCurrencyApiId')]),
    ).toEqual([[0, 'BaseCurrencyApiId']])
  })

  test.each([
    ['a string DivinePrice', { DivinePrice: '393.2' }],
    ['a string IsCurrent', { IsCurrent: 'true' }],
  ])('%s is a schema issue', (_name, change) => {
    expect(issuesOf(leaguesResponse, [{ ...league, ...change }])).toHaveLength(
      1,
    )
  })

  test('an empty list is a schema issue', () => {
    expect(issuesOf(leaguesResponse, [])).toHaveLength(1)
  })

  test('two current leagues are both kept, in source order', () => {
    const names = parsed(leaguesResponse, [
      { ...league, Value: 'A' },
      { ...league, Value: 'B' },
    ]).map(each => each.name)
    expect(names).toEqual(['A', 'B'])
  })
})

describe('categories schema', () => {
  const category = (apiId: string) => ({
    CurrencyCategoryId: 1,
    ApiId: apiId,
    Label: apiId.toUpperCase(),
    Icon: 'https://web.poecdn.com/x.png',
  })

  test('categories split into currency and unique, each with apiId and label', () => {
    expect(
      parsed(categoriesResponse, {
        CurrencyCategories: [category('currency'), category('fragments')],
        UniqueCategories: [category('accessory')],
      }),
    ).toEqual({
      currency: [
        { apiId: 'currency', label: 'CURRENCY' },
        { apiId: 'fragments', label: 'FRAGMENTS' },
      ],
      unique: [{ apiId: 'accessory', label: 'ACCESSORY' }],
    })
  })

  test('empty lists stay empty', () => {
    expect(
      parsed(categoriesResponse, {
        CurrencyCategories: [],
        UniqueCategories: [],
      }),
    ).toEqual({ currency: [], unique: [] })
  })

  test('a missing CurrencyCategories is a schema issue', () => {
    expect(pathsOf(categoriesResponse, { UniqueCategories: [] })).toEqual([
      ['CurrencyCategories'],
    ])
  })
})

describe('items schema', () => {
  test('an item keeps itemId, apiId, baseItemTypeId, text, category and currentPrice', () => {
    expect(parsed(itemsResponse, [item])).toEqual([
      {
        itemId: 291,
        apiId: 'divine',
        baseItemTypeId: 'Metadata/Items/Currency/CurrencyModValues',
        text: 'Divine Orb',
        category: 'currency',
        currentPrice: 398.46997326997325,
      },
    ])
  })

  test('a unique has null apiId and baseItemTypeId', () => {
    const [unique] = parsed(itemsResponse, [
      { ...item, ItemId: 25, ApiId: null, BaseItemTypeId: null },
    ])
    expect([unique?.apiId, unique?.baseItemTypeId]).toEqual([null, null])
  })

  test.each([
    ['a null CurrentPrice', { CurrentPrice: null }, 'CurrentPrice'],
    ['a string ItemId', { ItemId: '291' }, 'ItemId'],
  ])('%s is a schema issue', (_name, change, field) => {
    expect(pathsOf(itemsResponse, [{ ...item, ...change }])).toEqual([
      [0, field],
    ])
  })

  test('an empty list is valid', () => {
    expect(parsed(itemsResponse, [])).toEqual([])
  })

  test('two items with one ApiId are both kept', () => {
    expect(
      parsed(itemsResponse, [item, { ...item, ItemId: 292 }]),
    ).toHaveLength(2)
  })
})

describe('category page schema', () => {
  const only = (body: unknown) => parsed(categoryPageResponse, body).items[0]
  const price = (value: number) => value

  test('a category item keeps currentQuantity and its price logs, oldest first', () => {
    const result = only(page())
    expect(Object.keys(result ?? {}).sort()).toEqual(
      [
        'itemId',
        'apiId',
        'baseItemTypeId',
        'text',
        'category',
        'currentPrice',
        'currentQuantity',
        'priceLogs',
      ].sort(),
    )
    expect(result?.priceLogs.map(point => point?.price)).toEqual([
      price(401),
      price(402),
      price(403),
    ])
    expect(result?.priceLogs[0]?.time).toBe('2026-12-07T01:00:00.000Z')
  })

  test('a null price log stays null in its mirrored place and never becomes 0', () => {
    const result = only(
      page([{ ...categoryItem, PriceLogs: [log(3), null, log(1)] }]),
    )
    expect(result?.priceLogs.map(point => point?.price ?? null)).toEqual([
      401,
      null,
      403,
    ])
  })

  test('logs that are all null stay null', () => {
    expect(
      only(page([{ ...categoryItem, PriceLogs: [null, null] }]))?.priceLogs,
    ).toEqual([null, null])
  })

  test('a null CurrentPrice and CurrentQuantity are kept as null', () => {
    const result = only(
      page([{ ...categoryItem, CurrentPrice: null, CurrentQuantity: null }]),
    )
    expect([result?.currentPrice, result?.currentQuantity]).toEqual([
      null,
      null,
    ])
  })

  test('an empty page for an unknown category is valid', () => {
    expect(
      parsed(categoryPageResponse, {
        CurrentPage: 1,
        Pages: 0,
        Total: 0,
        Items: [],
      }),
    ).toEqual({
      page: 1,
      pages: 0,
      total: 0,
      items: [],
    })
  })

  test('a real price of 0 is kept', () => {
    const result = only(
      page([{ ...categoryItem, PriceLogs: [{ ...log(1), Price: 0 }] }]),
    )
    expect(result?.priceLogs[0]?.price).toBe(0)
  })

  test('a log with a null Price is a schema issue', () => {
    expect(
      pathsOf(
        categoryPageResponse,
        page([
          { ...categoryItem, PriceLogs: [log(3), { ...log(2), Price: null }] },
        ]),
      ),
    ).toEqual([['Items', 0, 'PriceLogs', 1, 'Price']])
  })

  test('logs already oldest first are a schema issue at the first offending index', () => {
    expect(
      pathsOf(
        categoryPageResponse,
        page([
          { ...categoryItem, PriceLogs: [log(1), log(2), log(3), log(4)] },
        ]),
      ),
    ).toEqual([['Items', 0, 'PriceLogs', 2]])
  })

  test('logs with the same Time are kept, reversed', () => {
    const same = [log(5, 1), log(5, 2), log(5, 3)]
    expect(
      only(page([{ ...categoryItem, PriceLogs: same }]))?.priceLogs.map(
        point => point?.price,
      ),
    ).toEqual([3, 2, 1])
  })

  test('a missing CurrentPage is a schema issue', () => {
    expect(
      pathsOf(categoryPageResponse, without(page(), 'CurrentPage')),
    ).toEqual([['CurrentPage']])
  })
})

describe('hourly history schema', () => {
  test('hourly points come out oldest first as UTC instants', () => {
    const result = parsed(hourlyHistoryResponse, hourly())
    expect(Object.keys(result)).toEqual(['points', 'hasMore'])
    expect(result.hasMore).toBe(true)
    expect(result.points).toEqual([
      { time: '2026-12-07T01:00:00.000Z', price: 401, quantity: 1001 },
      { time: '2026-12-07T02:00:00.000Z', price: 402, quantity: 1002 },
      { time: '2026-12-07T03:00:00.000Z', price: 403, quantity: 1003 },
    ])
  })

  test('an unknown item gives no points and hasMore false', () => {
    expect(
      parsed(hourlyHistoryResponse, { PriceHistory: [], HasMore: false }),
    ).toEqual({
      points: [],
      hasMore: false,
    })
  })

  test('a missing HasMore is a schema issue', () => {
    expect(pathsOf(hourlyHistoryResponse, { PriceHistory: [] })).toEqual([
      ['HasMore'],
    ])
  })

  test('a point with a null Price is a schema issue', () => {
    expect(
      pathsOf(hourlyHistoryResponse, hourly([{ ...log(1), Price: null }])),
    ).toEqual([['PriceHistory', 0, 'Price']])
  })

  test('points oldest first in the source are a schema issue', () => {
    expect(
      pathsOf(hourlyHistoryResponse, hourly([log(1), log(2), log(3), log(4)])),
    ).toEqual([['PriceHistory', 2]])
  })

  test('points with the same Time are kept, reversed', () => {
    const same = [log(5, 1), log(5, 2), log(5, 3)]
    expect(
      parsed(hourlyHistoryResponse, hourly(same)).points.map(
        point => point.price,
      ),
    ).toEqual([3, 2, 1])
  })

  test('a fractional Quantity is a schema issue', () => {
    expect(
      issuesOf(hourlyHistoryResponse, hourly([{ ...log(1), Quantity: 1.5 }])),
    ).toHaveLength(1)
  })
})

describe('daily history schema', () => {
  test('a daily stat keeps open, high, low, close, average and volume at midnight UTC', () => {
    const result = parsed(dailyHistoryResponse, daily())
    expect(result.baseCurrency).toBe('exalted')
    expect(result.hasMore).toBe(false)
    expect(result.days.map(each => each.time)).toEqual([
      '2026-12-05T00:00:00.000Z',
      '2026-12-06T00:00:00.000Z',
    ])
    expect(result.days[0]).toEqual({
      time: '2026-12-05T00:00:00.000Z',
      open: 357.76,
      high: 535.31,
      low: 329.78,
      close: 444.84,
      average: 423.92,
      volume: 2605941,
    })
  })

  test('a null BaseCurrencyApiId gives baseCurrency null', () => {
    expect(
      parsed(dailyHistoryResponse, { ...daily(), BaseCurrencyApiId: null })
        .baseCurrency,
    ).toBeNull()
  })

  test('days newest first are a schema issue', () => {
    expect(
      pathsOf(
        dailyHistoryResponse,
        daily([
          stat('2026-12-03'),
          stat('2026-12-06'),
          stat('2026-12-05'),
          stat('2026-12-04'),
        ]),
      ),
    ).toEqual([['DailyStats', 2]])
  })

  test('a fractional Volume is a schema issue', () => {
    expect(
      issuesOf(dailyHistoryResponse, daily([stat('2026-12-05', 1.5)])),
    ).toHaveLength(1)
  })

  test('no days and hasMore true is valid', () => {
    expect(
      parsed(dailyHistoryResponse, { ...daily([]), HasMore: true }),
    ).toMatchObject({
      days: [],
      hasMore: true,
    })
  })

  test('days with the same Time are kept in source order', () => {
    const same = [stat('2026-12-05', 1), stat('2026-12-05', 2)]
    expect(
      parsed(dailyHistoryResponse, daily(same)).days.map(each => each.volume),
    ).toEqual([1, 2])
  })
})

describe('snapshot history schema', () => {
  test('snapshots come out oldest first with Epoch as an instant and Meta.HasMore as hasMore', () => {
    const result = parsed(snapshotHistoryResponse, snapshots())
    expect(result.snapshots.map(each => each.time)).toEqual([
      '2026-12-07T17:00:00.000Z',
      '2026-12-07T18:00:00.000Z',
      '2026-12-07T19:00:00.000Z',
    ])
    expect(result.hasMore).toBe(true)
    expect(result.baseCurrency).toBe('exalted')
  })

  test('HasMore at the top level with no Meta is a schema issue', () => {
    const body = { ...without(snapshots(), 'Meta'), HasMore: true }
    expect(pathsOf(snapshotHistoryResponse, body)).toEqual([['Meta']])
  })

  test('a null BaseCurrencyApiId gives baseCurrency null', () => {
    expect(
      parsed(snapshotHistoryResponse, {
        ...snapshots(),
        BaseCurrencyApiId: null,
      }).baseCurrency,
    ).toBeNull()
  })

  test('snapshots oldest first in the source are a schema issue at the first offending index', () => {
    const epochs = [1796659200, 1796662800, 1796666400, 1796670000]
    expect(
      pathsOf(snapshotHistoryResponse, snapshots(epochs.map(snapshot))),
    ).toEqual([['Data', 2]])
  })

  test('an empty Data is valid', () => {
    expect(parsed(snapshotHistoryResponse, snapshots([])).snapshots).toEqual([])
  })

  test('live float values are kept as given', () => {
    expect(
      parsed(snapshotHistoryResponse, snapshots()).snapshots[0],
    ).toMatchObject({
      volume: 36485625.38035445,
      marketCap: 624289950.585708,
    })
  })
})

type ScoutEndpoints = typeof poe2scout.endpoints

function urlOf<K extends keyof ScoutEndpoints>(
  name: K,
  input: z.input<ScoutEndpoints[K]['params']>,
): string {
  const endpoint = poe2scout.endpoints[name]
  return endpoint.url(endpoint.params.parse(input) as never)
}

const ROOT = 'https://api.poe2scout.com/poe2/Leagues'
const RUNES = `${ROOT}/Runes%20of%20Aldur`

describe('poe2scout endpoints', () => {
  test('poe2scout has exactly the seven endpoints', () => {
    expect(Object.keys(poe2scout.endpoints)).toEqual([
      'leagues',
      'categories',
      'items',
      'currencies-by-category',
      'hourly-history',
      'daily-history',
      'snapshot-history',
    ])
  })

  test('poe2scout settings are 1 request per 2 s and a 5 min TTL, with no endpoint override and no POST', () => {
    expect(sourceSettings([poe2scout])).toEqual({
      poe2scout: {
        origin: 'https://api.poe2scout.com',
        rules: [{ hits: 1, periodS: 2, restrictS: 0 }],
        cacheTtlMs: 300_000,
      },
    })
    for (const endpoint of Object.values(poe2scout.endpoints)) {
      expect(endpoint.cacheTtlMs).toBeUndefined()
      expect(endpoint.method).toBeUndefined()
    }
  })

  test('the adapters list that @poe2/sources exports holds poe2scout', () => {
    expect(index.adapters).toContain(poe2scout)
    expect(index.poe2scout).toBe(poe2scout)
  })

  test('every endpoint builds its URL', () => {
    const league = 'Runes of Aldur'
    expect(urlOf('leagues', {})).toBe(ROOT)
    expect(urlOf('categories', { league })).toBe(`${RUNES}/Items/Categories`)
    expect(urlOf('items', { league })).toBe(`${RUNES}/Items`)
    expect(
      urlOf('currencies-by-category', { league, category: 'currency' }),
    ).toBe(
      `${RUNES}/Currencies/ByCategory?category=currency&perPage=200&page=1`,
    )
    expect(urlOf('hourly-history', { league, itemId: 291, count: 3 })).toBe(
      `${RUNES}/Items/291/History?logCount=3`,
    )
    expect(urlOf('daily-history', { league, itemId: 291, count: 3 })).toBe(
      `${RUNES}/Items/291/DailyStatsHistory?dayCount=3`,
    )
    expect(urlOf('snapshot-history', { league, count: 3 })).toBe(
      `${RUNES}/SnapshotHistory?limit=3`,
    )
  })

  test('every URL is one of the seven allowed paths, with the league as one encoded segment', () => {
    const league = '../Items/PriceHistory'
    const urls = [
      urlOf('categories', { league }),
      urlOf('items', { league }),
      urlOf('currencies-by-category', { league, category: 'currency' }),
      urlOf('hourly-history', { league, itemId: 291, count: 3 }),
      urlOf('daily-history', { league, itemId: 291, count: 3 }),
      urlOf('snapshot-history', { league, count: 3 }),
    ]
    for (const url of urls) {
      const [, , , , , segment, ...rest] = url.split('/')
      expect(segment).toBe('..%2FItems%2FPriceHistory')
      expect(rest.join('/')).not.toContain('PriceHistory')
      expect(url).not.toMatch(/SnapshotPairs|referenceCurrency/)
    }
  })

  const countLimits = [
    ['hourly-history', 1000],
    ['daily-history', 400],
    ['snapshot-history', 1000],
  ] as const

  const countAccepted = (
    name: (typeof countLimits)[number][0],
    count: number,
  ) =>
    poe2scout.endpoints[name].params.safeParse({
      league: 'L',
      itemId: 291,
      count,
    }).success

  test.each(
    countLimits.flatMap(([name, max]) =>
      [0, 2.5, max + 1].map(count => [name, count] as const),
    ),
  )('%s refuses a count of %s', (name, count) => {
    expect(countAccepted(name, count)).toBe(false)
  })

  test.each(countLimits)('%s accepts a count of %s', (name, max) => {
    expect(countAccepted(name, max)).toBe(true)
  })

  test.each([
    ['hourly-history', { endTime: '2026-11-01T00:00:00' }],
    ['daily-history', { endDate: '2026-11-1' }],
    ['daily-history', { endDate: '2026-13-01' }],
    ['daily-history', { endDate: '2026-01-00' }],
    ['snapshot-history', { endEpoch: 0 }],
    ['snapshot-history', { endEpoch: JS_DATE_MAX_EPOCH_S + 1 }],
  ] as const)('%s refuses a bad window end', (name, end) => {
    const params = { league: 'L', itemId: 291, count: 3, ...end }
    expect(poe2scout.endpoints[name].params.safeParse(params).success).toBe(
      false,
    )
  })

  test('a window end is sent exactly, and left out when absent', () => {
    const league = 'Runes of Aldur'
    expect(
      urlOf('hourly-history', {
        league,
        itemId: 291,
        count: 3,
        endTime: '2026-11-01T00:00:00Z',
      }),
    ).toBe(
      `${RUNES}/Items/291/History?logCount=3&endTime=2026-11-01T00%3A00%3A00Z`,
    )
    expect(
      urlOf('daily-history', {
        league,
        itemId: 291,
        count: 3,
        endDate: '2026-11-01',
      }),
    ).toBe(`${RUNES}/Items/291/DailyStatsHistory?dayCount=3&endDate=2026-11-01`)
    expect(
      urlOf('snapshot-history', { league, count: 3, endEpoch: 1796666400 }),
    ).toBe(`${RUNES}/SnapshotHistory?limit=3&endEpoch=1796666400`)
  })

  test('the category page defaults to page 1 and takes another', () => {
    const base = { league: 'Runes of Aldur', category: 'currency' }
    expect(urlOf('currencies-by-category', base)).toContain(
      'perPage=200&page=1',
    )
    expect(urlOf('currencies-by-category', { ...base, page: 2 })).toContain(
      'perPage=200&page=2',
    )
  })

  test('defaultSources no longer has poe2scout', () => {
    expect(Object.keys(defaultSources)).not.toContain('poe2scout')
  })

  const leagueEndpoints = [
    'categories',
    'items',
    'currencies-by-category',
    'hourly-history',
    'daily-history',
    'snapshot-history',
  ] as const

  const validParams = {
    league: 'L',
    category: 'currency',
    itemId: 291,
    count: 3,
  }

  const accepted = (
    name: (typeof leagueEndpoints)[number],
    change: object = {},
  ) =>
    poe2scout.endpoints[name].params.safeParse({ ...validParams, ...change })
      .success

  test.each(leagueEndpoints)('%s accepts valid params', name => {
    expect(accepted(name)).toBe(true)
  })

  test.each(
    leagueEndpoints.flatMap(name =>
      ['', '.', '..'].map(league => [name, league] as const),
    ),
  )('%s refuses the league %j', (name, league) => {
    expect(accepted(name, { league })).toBe(false)
  })

  test.each([
    ['currencies-by-category', { category: '' }],
    ['hourly-history', { itemId: 0 }],
    ['daily-history', { itemId: 0 }],
  ] as const)('%s refuses %j', (name, change) => {
    expect(accepted(name, change)).toBe(false)
  })
})

const CONTACT = 'policy-check@example.com'
const SCOUT = 'https://api.poe2scout.com'
const FIVE_MINUTES = 300_000

describe('poe2scout usage policy', () => {
  let agent: MockAgent
  let http: HttpClient<'poe2scout'>
  let dispatched: { path: string; at: number; userAgent: string }[]

  beforeEach(() => {
    vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    agent = new MockAgent()
    agent.disableNetConnect()
    dispatched = []
    http = createHttpClient<'poe2scout'>({
      config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([poe2scout]),
      dispatcher: agent,
      cache: { store: createMemoryHttpCacheStore() },
    })
  })

  afterEach(async () => {
    await agent.close()
    vi.useRealTimers()
  })

  function reply(path: string, status: number, body: unknown) {
    agent
      .get(SCOUT)
      .intercept({ path: url => url.startsWith(path), method: 'GET' })
      .reply(status, opts => {
        const agentHeaders = opts.headers as Record<string, string> | undefined
        dispatched.push({
          path: opts.path,
          at: Date.now(),
          userAgent: agentHeaders?.['user-agent'] ?? '',
        })
        return JSON.stringify(body)
      })
  }

  const items = '/poe2/Leagues/L/Items'
  const itemList = [item]

  test('a call read again inside 5 minutes is a hit with no request', async () => {
    reply(items, 200, itemList)
    const first = await fetchSource(http, poe2scout, 'items', { league: 'L' })
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1)
    const second = await fetchSource(http, poe2scout, 'items', { league: 'L' })
    expect([first.cache, second.cache]).toEqual(['miss', 'hit'])
    expect(dispatched).toHaveLength(1)
  })

  test('a call read again after 5 minutes sends a new request', async () => {
    reply(items, 200, itemList)
    reply(items, 200, itemList)
    await fetchSource(http, poe2scout, 'items', { league: 'L' })
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    const second = await fetchSource(http, poe2scout, 'items', { league: 'L' })
    expect(second.cache).toBe('miss')
    expect(dispatched).toHaveLength(2)
  })

  test('a poe2scout request carries the contact User-Agent', async () => {
    reply(items, 200, itemList)
    await fetchSource(http, poe2scout, 'items', { league: 'L' })
    expect(dispatched[0]?.userAgent).toContain(CONTACT)
  })

  test('two calls at once start 2000 ms apart', async () => {
    reply(items, 200, itemList)
    reply('/poe2/Leagues', 200, [league])
    const calls = Promise.all([
      fetchSource(http, poe2scout, 'items', { league: 'L' }),
      fetchSource(http, poe2scout, 'leagues', {}),
    ])
    await vi.advanceTimersByTimeAsync(2000)
    await calls
    expect(dispatched.map(each => each.at)).toEqual([0, 2000])
  })

  test('a 400 for an unknown league is a SourceResponseError with its status', async () => {
    reply(items, 400, 'Invalid league.')
    const error = await fetchSource(http, poe2scout, 'items', {
      league: 'L',
    }).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 400 })
  })

  test('a 404 for an unknown item in daily history is a SourceResponseError with its status', async () => {
    reply('/poe2/Leagues/L/Items/999999/DailyStatsHistory', 404, {
      detail: 'Item does not exist',
    })
    const error = await fetchSource(http, poe2scout, 'daily-history', {
      league: 'L',
      itemId: 999999,
      count: 3,
    }).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 404 })
  })

  test('a history call sends one request and no page beyond the window', async () => {
    reply('/poe2/Leagues/L/Items/291/History', 200, hourly())
    const { data } = await fetchSource(http, poe2scout, 'hourly-history', {
      league: 'L',
      itemId: 291,
      count: 3,
    })
    expect(data.hasMore).toBe(true)
    expect(dispatched).toHaveLength(1)
  })

  test('an unknown key in a snapshot answer is dropped', async () => {
    reply('/poe2/Leagues/L/SnapshotHistory', 200, { ...snapshots(), Extra: 1 })
    const { data } = await fetchSource(http, poe2scout, 'snapshot-history', {
      league: 'L',
      count: 3,
    })
    expect(Object.keys(data).sort()).toEqual([
      'baseCurrency',
      'hasMore',
      'snapshots',
    ])
  })

  test('bad params throw a ZodError and send nothing', async () => {
    const error = await fetchSource(http, poe2scout, 'items', {
      league: '..',
    }).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ZodError)
    expect(dispatched).toEqual([])
  })
})

describe('poe2scout recorded fixtures', () => {
  let open: ReplayClient<'poe2scout'>[]
  let dir: string

  beforeEach(async () => {
    open = []
    dir = await mkdtemp(join(tmpdir(), 'poe2-scout-'))
  })

  afterEach(async () => {
    for (const client of open) await client.close()
    await rm(dir, { recursive: true, force: true })
  })

  async function replay(file: string): Promise<SourceHttp<'poe2scout'>> {
    const client = await replayClient(`poe2scout/${file}.json`, {
      adapters: [poe2scout],
    })
    open.push(client)
    return client.http
  }

  async function recordedLeague(): Promise<string> {
    const { data } = await fetchSource(
      await replay('leagues'),
      poe2scout,
      'leagues',
      {},
    )
    return currentScoutLeague(data)
  }

  type Stored = {
    snapshot: { responses: { body: string }[] }
  }

  async function storedOf(file: string): Promise<Stored[]> {
    return JSON.parse(
      await readFile(fixturePath(`poe2scout/${file}.json`), 'utf8'),
    ) as Stored[]
  }

  async function withBody(
    file: string,
    edit: (body: unknown) => unknown,
  ): Promise<string> {
    const stored = await storedOf(file)
    const response = stored[0]?.snapshot.responses[0]
    if (response === undefined) throw new Error('the fixture has no response')
    const body: unknown = JSON.parse(
      Buffer.from(response.body, 'base64').toString('utf8'),
    )
    response.body = Buffer.from(JSON.stringify(edit(body))).toString('base64')
    await writeFile(join(dir, `${file}.json`), JSON.stringify(stored))
    return join(dir, `${file}.json`)
  }

  async function replayEdited(path: string): Promise<SourceHttp<'poe2scout'>> {
    const client = await replayClient(path, { adapters: [poe2scout] })
    open.push(client)
    return client.http
  }

  const times = (list: { time: string }[]) => list.map(each => each.time)
  const ascending = (list: string[]) =>
    list.every((time, at) => time >= (list[at - 1] ?? time))

  test('the recorded leagues replay with at least one current league', async () => {
    const { data } = await fetchSource(
      await replay('leagues'),
      poe2scout,
      'leagues',
      {},
    )
    const ended = data.filter(each => !each.isCurrent)
    expect(data.some(each => each.isCurrent)).toBe(true)
    expect(ended.length).toBeLessThanOrEqual(1)
  })

  test('the recorded categories hold the currency category', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('categories'),
      poe2scout,
      'categories',
      { league },
    )
    expect(data.currency.some(each => each.apiId === 'currency')).toBe(true)
    expect(data.currency.length).toBeLessThanOrEqual(4)
    expect(data.unique.length).toBeLessThanOrEqual(2)
  })

  test('the recorded item list replays from one request and holds the Divine Orb', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('items'),
      poe2scout,
      'items',
      { league },
    )
    const divine = data.find(each => each.apiId === 'divine')
    expect(data.length).toBeLessThanOrEqual(4)
    expect(divine?.itemId).toBe(DIVINE_ITEM_ID)
    expect(divine?.baseItemTypeId).not.toBeNull()
  })

  test('the recorded currency page replays with price logs oldest first', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('currencies-currency'),
      poe2scout,
      'currencies-by-category',
      { league, category: 'currency' },
    )
    expect(data.items.length).toBeGreaterThanOrEqual(1)
    expect(data.items.length).toBeLessThanOrEqual(4)
    for (const each of data.items) {
      const logs = each.priceLogs.flatMap(point => (point ? [point] : []))
      expect(ascending(times(logs))).toBe(true)
    }
  })

  test('the recorded hourly history holds at least one point, oldest first', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('hourly-history'),
      poe2scout,
      'hourly-history',
      {
        league,
        itemId: DIVINE_ITEM_ID,
        count: 3,
      },
    )
    expect(data.points.length).toBeGreaterThanOrEqual(1)
    expect(ascending(times(data.points))).toBe(true)
    expect(data.points.every(point => point.time.endsWith('Z'))).toBe(true)
  })

  test('the recorded daily history replays oldest first', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('daily-history'),
      poe2scout,
      'daily-history',
      {
        league,
        itemId: DIVINE_ITEM_ID,
        count: 3,
      },
    )
    expect(data.days.length).toBeGreaterThanOrEqual(1)
    expect(data.days.length).toBeLessThanOrEqual(3)
    expect(ascending(times(data.days))).toBe(true)
    expect(data.days.every(each => each.time.endsWith('T00:00:00.000Z'))).toBe(
      true,
    )
  })

  test('the recorded snapshot history replays oldest first', async () => {
    const league = await recordedLeague()
    const { data } = await fetchSource(
      await replay('snapshot-history'),
      poe2scout,
      'snapshot-history',
      {
        league,
        count: 3,
      },
    )
    expect(data.snapshots.length).toBeGreaterThanOrEqual(1)
    expect(data.snapshots.length).toBeLessThanOrEqual(3)
    expect(ascending(times(data.snapshots))).toBe(true)
  })

  test('every committed poe2scout fixture is under 20 kB of response body', async () => {
    const files = await readdir(join(fixturesDir, 'poe2scout'))
    expect(files).toHaveLength(7)
    for (const file of files) {
      const [entry] = await storedOf(file.replace('.json', ''))
      for (const response of entry?.snapshot.responses ?? []) {
        expect(Buffer.from(response.body, 'base64').length).toBeLessThan(20_000)
      }
    }
  })

  test('a null written into the recorded page replays as null', async () => {
    const league = await recordedLeague()
    const edited = await withBody('currencies-currency', body => {
      const first = (body as { Items: { PriceLogs: unknown[] }[] }).Items[0]
      if (first === undefined) throw new Error('no item')
      first.PriceLogs[0] = null
      return body
    })
    const { data } = await fetchSource(
      await replayEdited(edited),
      poe2scout,
      'currencies-by-category',
      { league, category: 'currency' },
    )
    expect(data.items[0]?.priceLogs.at(-1)).toBeNull()
  })

  const drift: [
    string,
    string,
    (http: SourceHttp<'poe2scout'>, league: string) => Promise<unknown>,
  ][] = [
    ['leagues', 'Value', http => fetchSource(http, poe2scout, 'leagues', {})],
    [
      'categories',
      'CurrencyCategories',
      (http, league) => fetchSource(http, poe2scout, 'categories', { league }),
    ],
    [
      'items',
      'ItemId',
      (http, league) => fetchSource(http, poe2scout, 'items', { league }),
    ],
    [
      'currencies-currency',
      'Items',
      (http, league) =>
        fetchSource(http, poe2scout, 'currencies-by-category', {
          league,
          category: 'currency',
        }),
    ],
    [
      'hourly-history',
      'PriceHistory',
      (http, league) =>
        fetchSource(http, poe2scout, 'hourly-history', {
          league,
          itemId: DIVINE_ITEM_ID,
          count: 3,
        }),
    ],
    [
      'daily-history',
      'DailyStats',
      (http, league) =>
        fetchSource(http, poe2scout, 'daily-history', {
          league,
          itemId: DIVINE_ITEM_ID,
          count: 3,
        }),
    ],
    [
      'snapshot-history',
      'Meta',
      (http, league) =>
        fetchSource(http, poe2scout, 'snapshot-history', { league, count: 3 }),
    ],
  ]

  test.each(drift)(
    'a renamed field in %s (%s) throws SourceSchemaError',
    async (file, field, call) => {
      const league = await recordedLeague()
      const rename = (entry: Record<string, unknown>) => {
        const { [field]: value, ...rest } = entry
        return { ...rest, [`${field}Renamed`]: value }
      }
      const edited = await withBody(file, body =>
        Array.isArray(body)
          ? [rename((body as unknown[])[0] as Record<string, unknown>)]
          : rename(body as Record<string, unknown>),
      )
      const error = await call(await replayEdited(edited), league).catch(
        (thrown: unknown) => thrown,
      )
      expect(error).toBeInstanceOf(SourceSchemaError)
    },
  )
})

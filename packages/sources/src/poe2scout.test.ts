import { describe, expect, test } from 'vitest'
import { type z } from 'zod'
import { DAY_PATTERN as backfillDayPattern } from './backfill.ts'
import {
  categoriesResponse,
  categoryPageResponse,
  dailyHistoryResponse,
  DAY_PATTERN,
  hourlyHistoryResponse,
  itemsResponse,
  JS_DATE_MAX_EPOCH_S,
  leaguesResponse,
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

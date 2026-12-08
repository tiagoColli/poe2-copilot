import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { SourceResponseError } from './errors.ts'
import {
  currentHour,
  exchangeHourResponse,
  isNotPublished,
  lastCompleteHour,
} from './ggg.ts'
import {
  DIVINE,
  EXALTED,
  PROBED_HOUR,
  rawHour,
  rawMarket,
} from './test-ggg-hour.ts'

function issuePaths(body: unknown): PropertyKey[][] {
  const result = exchangeHourResponse.safeParse(body)
  if (result.success) throw new Error('expected the body to be refused')
  return result.error.issues.map(issue => issue.path)
}

describe('currency exchange hour schema', () => {
  test('a market becomes league, pair and two sides in market_pair order with volume, stocks and ratios', () => {
    const hour = exchangeHourResponse.parse(rawHour([rawMarket()]))
    expect(hour.markets).toEqual([
      {
        league: 'Standard',
        pair: [DIVINE, EXALTED],
        sides: [
          {
            item: DIVINE,
            volumeTraded: 204,
            lowestStock: 3,
            highestStock: 95,
            lowestRatio: 1,
            highestRatio: 1,
          },
          {
            item: EXALTED,
            volumeTraded: 78739,
            lowestStock: 1200,
            highestStock: 41000,
            lowestRatio: 460,
            highestRatio: 351,
          },
        ],
      },
    ])
    expect(Object.keys(hour.markets[0] ?? {}).sort()).toEqual([
      'league',
      'pair',
      'sides',
    ])
  })

  test('next_change_id comes back as nextChangeId, even when it is not hour + 3600', () => {
    const hour = exchangeHourResponse.parse(
      rawHour([rawMarket()], PROBED_HOUR + 7200),
    )
    expect(hour.nextChangeId).toBe(PROBED_HOUR + 7200)
  })

  test('an hour with no markets parses to an empty list', () => {
    expect(exchangeHourResponse.parse(rawHour([]))).toEqual({
      nextChangeId: PROBED_HOUR + 3600,
      markets: [],
    })
  })

  test('sides follow market_pair, whatever the order of the record keys', () => {
    const market = rawMarket()
    market.lowest_ratio = { [EXALTED]: 460, [DIVINE]: 1 }
    market.volume_traded = { [EXALTED]: 78739, [DIVINE]: 204 }
    const [parsed] = exchangeHourResponse.parse(rawHour([market])).markets
    expect(parsed?.sides.map(each => each.item)).toEqual([DIVINE, EXALTED])
    expect(parsed?.sides.map(each => each.lowestRatio)).toEqual([1, 460])
    expect(parsed?.sides.map(each => each.volumeTraded)).toEqual([204, 78739])
  })

  test('a per-side record missing a pair item is refused at its field', () => {
    const market = rawMarket()
    market.lowest_ratio = { [DIVINE]: 1 }
    expect(issuePaths(rawHour([market]))).toEqual([
      ['markets', 0, 'lowest_ratio'],
    ])
  })

  test('a per-side record with a third item is refused at its field', () => {
    const market = rawMarket()
    market.volume_traded = { ...market.volume_traded, other: 3 }
    expect(issuePaths(rawHour([market]))).toEqual([
      ['markets', 0, 'volume_traded'],
    ])
  })

  test('a pair that names the same item twice is refused at market_pair', () => {
    const market = rawMarket('Standard', [DIVINE, DIVINE])
    expect(issuePaths(rawHour([market]))).toEqual([
      ['markets', 0, 'market_pair'],
    ])
  })

  test('a pair of three items is refused', () => {
    const market = { ...rawMarket(), market_pair: [DIVINE, EXALTED, 'x'] }
    expect(issuePaths(rawHour([market]))[0]?.slice(0, 3)).toEqual([
      'markets',
      0,
      'market_pair',
    ])
  })

  test.each([1.5, -1, '460'])('a ratio of %j is refused', value => {
    const market = rawMarket()
    market.highest_ratio = { [DIVINE]: 1, [EXALTED]: value as number }
    expect(issuePaths(rawHour([market]))[0]?.slice(0, 3)).toEqual([
      'markets',
      0,
      'highest_ratio',
    ])
  })

  test.each([
    ['missing', { markets: [] }],
    ['a string', { next_change_id: String(PROBED_HOUR), markets: [] }],
  ])('a next_change_id that is %s is refused', (_name, body) => {
    expect(issuePaths(body)).toEqual([['next_change_id']])
  })

  test('an unknown key on a market is dropped, and so is market_id', () => {
    const market = { ...rawMarket(), new_field: 'x' }
    const [parsed] = exchangeHourResponse.parse(rawHour([market])).markets
    expect(parsed).not.toHaveProperty('new_field')
    expect(parsed).not.toHaveProperty('market_id')
  })

  test('a broken second market is reported at markets[1]', () => {
    const broken = rawMarket('Standard', [EXALTED, EXALTED])
    expect(issuePaths(rawHour([rawMarket(), broken]))).toEqual([
      ['markets', 1, 'market_pair'],
    ])
  })
})

const H = 1796684400
const at = (iso: string) => new Date(iso)

describe('hours', () => {
  test.each([
    ['2026-12-07T23:30:00.000Z', H - 3600],
    ['2026-12-07T23:00:00.000Z', H - 7200],
    ['2026-12-07T23:00:59.999Z', H - 7200],
    ['2026-12-07T23:01:00.000Z', H - 3600],
    ['2026-12-07T22:59:59.999Z', H - 7200],
  ])(
    'lastCompleteHour is the hour that ended last, one minute late, never the current hour (%s)',
    (iso, expected) => {
      const hour = lastCompleteHour(at(iso))
      expect(hour).toBe(expected)
      expect(hour).toBeLessThan(currentHour(at(iso)))
      expect(hour % 3600).toBe(0)
    },
  )

  test.each(['2026-12-07T23:59:59.999Z', '2026-12-07T23:00:00.000Z'])(
    'currentHour is the hour that holds the time (%s)',
    iso => {
      expect(currentHour(at(iso))).toBe(H)
    },
  )

  test('hours are counted in UTC whatever the offset the time was written with', () => {
    const local = at('2026-12-07T20:30:00-03:00')
    expect(currentHour(local)).toBe(H)
    expect(lastCompleteHour(local)).toBe(H - 3600)
  })
})

function gggError(
  body: string | undefined,
  { status = 404, source = 'ggg' }: { status?: number; source?: string } = {},
) {
  return new SourceResponseError({
    source,
    endpoint: source === 'ggg' ? 'currency-exchange' : 'exchange-overview',
    url: `https://web.poecdn.com/api/currency-exchange/poe2/${String(H)}`,
    status,
    ...(body === undefined ? {} : { body }),
  })
}

const NOT_PUBLISHED = JSON.stringify({ next_change_id: H, markets: [] })

describe('isNotPublished', () => {
  test('a ggg 404 whose body has the asked hour and no markets is not published', () => {
    expect(isNotPublished(gggError(NOT_PUBLISHED), H)).toBe(true)
  })

  test('an unknown key in that body still reads as not published', () => {
    const body = JSON.stringify({ next_change_id: H, markets: [], extra: 1 })
    expect(isNotPublished(gggError(body), H)).toBe(true)
  })

  test.each([
    ['the current hour, asked for a future one', NOT_PUBLISHED, H + 3600],
    [
      'the off-the-hour error',
      '{"error":{"code":1,"message":"Period must be on the hour"}}',
      H,
    ],
    [
      'markets that are not empty',
      JSON.stringify({ next_change_id: H, markets: [{}] }),
      H,
    ],
    [
      'a string id',
      JSON.stringify({ next_change_id: String(H), markets: [] }),
      H,
    ],
    ['an HTML page', '<html>not found</html>', H],
    ['an empty body', '', H],
    ['no body', undefined, H],
  ])(
    'isNotPublished is false for every other 404 body: %s',
    (_name, body, hour) => {
      expect(isNotPublished(gggError(body), hour)).toBe(false)
    },
  )

  test('a ggg 500 with the not-published body is false', () => {
    expect(isNotPublished(gggError(NOT_PUBLISHED, { status: 500 }), H)).toBe(
      false,
    )
  })

  test('a poe-ninja 404 with the not-published body is false', () => {
    expect(
      isNotPublished(gggError(NOT_PUBLISHED, { source: 'poe-ninja' }), H),
    ).toBe(false)
  })

  test.each([
    ['a ZodError', new z.ZodError([])],
    ['a plain Error', new Error(NOT_PUBLISHED)],
    ['undefined', undefined],
  ])('%s is false', (_name, error) => {
    expect(isNotPublished(error, H)).toBe(false)
  })
})

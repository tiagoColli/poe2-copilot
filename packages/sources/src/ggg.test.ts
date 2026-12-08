import { createHttpClient, createLogger, type HttpClient } from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { capture, type Capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { sourceSettings } from './define.ts'
import { SourceResponseError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import {
  currentHour,
  exchangeHourResponse,
  ggg,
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

const ORIGIN = 'https://web.poecdn.com'
const CONTACT = 'ggg-check@example.com'
const pathOf = (hour: number) => `/api/currency-exchange/poe2/${String(hour)}`

type Dispatched = { path: string; at: number; headers: Record<string, string> }

let agent: MockAgent
let http: HttpClient<'ggg'>
let dispatched: Dispatched[]
let out: Capture

function headersOf(headers: unknown): Record<string, string> {
  const pairs: unknown[] = Array.isArray(headers)
    ? headers
    : Object.entries(headers ?? {}).flat()
  const result: Record<string, string> = {}
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    result[String(pairs[i]).toLowerCase()] = String(pairs[i + 1])
  }
  return result
}

function makeClient(maxEntryBytes?: number): HttpClient<'ggg'> {
  return createHttpClient<'ggg'>({
    config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'info', nodeEnv: 'production', secrets: {} },
      out.stream,
    ),
    sources: sourceSettings([ggg]),
    dispatcher: agent,
    cache: {
      store: createMemoryHttpCacheStore(),
      ...(maxEntryBytes === undefined ? {} : { maxEntryBytes }),
    },
  })
}

function reply(hour: number, status: number, body: string, times = 1) {
  agent
    .get(ORIGIN)
    .intercept({ path: pathOf(hour), method: 'GET' })
    .reply(status, opts => {
      dispatched.push({
        path: pathOf(hour),
        at: Date.now(),
        headers: headersOf(opts.headers),
      })
      return body
    })
    .times(times)
}

async function settle<T>(promise: Promise<T>, ms = 0) {
  const result = promise.then(
    value => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  await vi.advanceTimersByTimeAsync(ms)
  return result
}

async function failure(promise: Promise<unknown>, ms = 0): Promise<unknown> {
  const result = await settle(promise, ms)
  if (result.ok) throw new Error('expected the call to fail')
  return result.error
}

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.parse('2026-12-07T23:30:00Z'),
    toFake: ['setTimeout', 'clearTimeout', 'Date'],
  })
  agent = new MockAgent()
  agent.disableNetConnect()
  dispatched = []
  out = capture()
  http = makeClient()
})

afterEach(async () => {
  await agent.close()
  vi.useRealTimers()
})

describe('ggg endpoint', () => {
  test('ggg has one endpoint, currency-exchange, whose URL is https://web.poecdn.com/api/currency-exchange/poe2/{hour}', () => {
    expect(Object.keys(ggg.endpoints)).toEqual(['currency-exchange'])
    expect(ggg.endpoints['currency-exchange'].url({ hour: 1796680800 })).toBe(
      'https://web.poecdn.com/api/currency-exchange/poe2/1796680800',
    )
  })

  test.each([
    3600,
    H - 3600,
    H,
    H + 36000,
    4_000_000_000 - (4_000_000_000 % 3600),
  ])(
    'every URL ggg can build is on web.poecdn.com under /api/currency-exchange/poe2/ (%i)',
    hour => {
      const url = new URL(ggg.endpoints['currency-exchange'].url({ hour }))
      expect(url.origin).toBe(ORIGIN)
      expect(url.pathname).toMatch(/^\/api\/currency-exchange\/poe2\/\d+$/)
      expect(url.search).toBe('')
    },
  )

  test('ggg settings are 1 request per 5 s and a 1 h TTL, with no endpoint override and no POST', () => {
    expect(sourceSettings([ggg])).toEqual({
      ggg: {
        origin: ORIGIN,
        rules: [{ hits: 1, periodS: 5, restrictS: 0 }],
        cacheTtlMs: 3_600_000,
      },
    })
    expect(ggg.endpoints['currency-exchange'].method).toBeUndefined()
    expect(ggg.endpoints['currency-exchange'].cacheTtlMs).toBeUndefined()
  })

  test.each([[H + 1], [0], [-3600], [1.5], [String(H)]])(
    'an hour of %j is refused with a ZodError before any request',
    async hour => {
      reply(H, 200, '{}')
      const error = await failure(
        fetchSource(http, ggg, 'currency-exchange', { hour } as never),
      )
      expect(error).toBeInstanceOf(z.ZodError)
      expect(dispatched).toHaveLength(0)
    },
  )

  test('ggg is not local-only: the hosted server may read the public CDN', () => {
    expect(ggg.localOnly).toBeUndefined()
  })
})

import {
  createHttpClient,
  createLogger,
  defaultSources,
  HttpStatusError,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { capture, type Capture } from '@poe2/core/testing'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { adapters, type SourceName } from './adapters.ts'
import { sourceSettings } from './define.ts'
import { SourceResponseError, SourceSchemaError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import { fixturePath } from './fixtures.ts'
import {
  currentHour,
  exchangeHourResponse,
  fetchExchangeHour,
  ggg,
  isNotPublished,
  lastCompleteHour,
} from './ggg.ts'
import * as index from './index.ts'
import { rawRegistry } from './raw-datasets.ts'
import { createSources, type Sources } from './sources.ts'
import {
  DIVINE,
  EXALTED,
  fullSizeHour,
  hourBody,
  PROBED_HOUR,
  rawHour,
  rawMarket,
  RECORDED_HOUR,
  RECORDED_NOT_PUBLISHED,
  recordedFixture,
} from './test-ggg-hour.ts'
import { replayClient, type ReplayClient } from './test-replay.ts'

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
  {
    status = 404,
    source = 'ggg',
    endpoint = 'currency-exchange',
  }: { status?: number; source?: string; endpoint?: string } = {},
) {
  return new SourceResponseError({
    source,
    endpoint,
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

  test.each([
    ['a poe-ninja', { source: 'poe-ninja' }],
    ['another ggg endpoint’s', { endpoint: 'exchange-overview' }],
  ])('%s 404 with the not-published body is false', (_name, origin) => {
    expect(isNotPublished(gggError(NOT_PUBLISHED, origin), H)).toBe(false)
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

const NOW = Date.parse('2026-12-07T23:30:00Z')
const LAST = H - 3600
const REROLL = 'Metadata/Items/Currency/CurrencyRerollRare'
const TWO_LEAGUES = [
  rawMarket('Standard'),
  rawMarket('Rise of the Abyssal', [EXALTED, DIVINE]),
  rawMarket('Standard', [EXALTED, REROLL]),
]
const BOTH = ['Standard', 'Rise of the Abyssal']

function sourcesOf(client: HttpClient<'ggg'> = http): Sources<'ggg'> {
  return createSources(client)
}

function published(hour: number, markets = TWO_LEAGUES, times = 1) {
  reply(hour, 200, hourBody(markets, hour + 3600), times)
}

function unpublished(hour: number, times = 1) {
  reply(hour, 404, JSON.stringify({ next_change_id: hour, markets: [] }), times)
}

function read(sources: Sources<'ggg'>, hour: number, leagues = BOTH) {
  return fetchExchangeHour(sources, { hour, leagues })
}

describe('fetchExchangeHour', () => {
  test('a published hour returns hour, nextChangeId, markets, fetchedAt and cache', async () => {
    published(LAST)
    const result = await read(sourcesOf(), LAST)
    expect(Object.keys(result).sort()).toEqual([
      'cache',
      'fetchedAt',
      'hour',
      'markets',
      'nextChangeId',
      'status',
    ])
    expect(result).toMatchObject({
      status: 'published',
      hour: LAST,
      nextChangeId: LAST + 3600,
      cache: 'miss',
      fetchedAt: new Date(NOW),
    })
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets).toHaveLength(3)
  })

  test('a 404 whose body has the requested next_change_id and no markets is not-published', async () => {
    unpublished(H)
    expect(await read(sourcesOf(), H)).toEqual({
      status: 'not-published',
      hour: H,
      retryAt: new Date(NOW + 60_000),
    })
  })

  test('a 404 with the off-the-hour error body rethrows the SourceResponseError unchanged', async () => {
    reply(H, 404, '{"error":{"code":1,"message":"Period must be on the hour"}}')
    const error = await failure(read(sourcesOf(), H))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({
      status: 404,
      message: `ggg currency-exchange: HTTP 404 for ${ORIGIN}${pathOf(H)}`,
    })
  })

  test('a 404 for another id rethrows the SourceResponseError unchanged', async () => {
    reply(LAST, 404, JSON.stringify({ next_change_id: H, markets: [] }))
    const error = await failure(read(sourcesOf(), LAST))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 404 })
  })

  test('a 503 three times rethrows the client error and remembers nothing', async () => {
    reply(LAST, 503, 'down', 3)
    const sources = sourcesOf()
    const error = await failure(read(sources, LAST), 10_000)
    expect(error).toBeInstanceOf(HttpStatusError)
    published(LAST)
    const again = await settle(read(sources, LAST), 10_000)
    expect(again).toMatchObject({ ok: true, value: { status: 'published' } })
    expect(dispatched).toHaveLength(4)
  })

  test('a not-published hour answers from memory for 60 s with no request, then asks once more', async () => {
    const sources = sourcesOf()
    unpublished(H, 2)
    const first = await read(sources, H)
    vi.setSystemTime(NOW + 59_999)
    expect(await read(sources, H)).toEqual(first)
    expect(dispatched).toHaveLength(1)
    vi.setSystemTime(NOW + 60_000)
    expect(await read(sources, H)).toEqual({
      status: 'not-published',
      hour: H,
      retryAt: new Date(NOW + 120_000),
    })
    expect(dispatched).toHaveLength(2)
  })

  test('a not-published hour does not stop another hour being asked', async () => {
    const sources = sourcesOf()
    unpublished(H)
    published(LAST)
    await read(sources, H)
    const other = await settle(read(sources, LAST), 5000)
    expect(other).toMatchObject({ ok: true, value: { status: 'published' } })
    expect(dispatched.map(each => each.path)).toEqual([pathOf(H), pathOf(LAST)])
  })

  test('the memory belongs to one Sources: another asks the hour itself', async () => {
    unpublished(H, 2)
    await read(sourcesOf(), H)
    const other = makeClient()
    await settle(read(sourcesOf(other), H))
    expect(dispatched).toHaveLength(2)
    await other.close()
  })

  test('a not-published hour later published is a cache hit, not not-published', async () => {
    const sources = sourcesOf()
    unpublished(H)
    await read(sources, H)
    vi.setSystemTime(NOW + 60_000)
    published(H)
    expect(await read(sources, H)).toMatchObject({
      status: 'published',
      cache: 'miss',
    })
    vi.setSystemTime(NOW + 120_000)
    expect(await read(sources, H)).toMatchObject({
      status: 'published',
      cache: 'hit',
    })
    expect(dispatched).toHaveLength(2)
  })

  test('markets of leagues not asked for are dropped before the result is returned', async () => {
    published(LAST)
    const result = await read(sourcesOf(), LAST, ['Standard'])
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets.map(market => market.league)).toEqual([
      'Standard',
      'Standard',
    ])
    expect(result.markets.map(market => market.pair[1])).toEqual([
      EXALTED,
      REROLL,
    ])
  })

  test('a league with no market gives a published hour with no markets', async () => {
    published(LAST)
    expect(await read(sourcesOf(), LAST, ['Not A League'])).toMatchObject({
      status: 'published',
      markets: [],
    })
  })

  test.each([[[]], [['']]])(
    'leagues %j are refused with a ZodError before any request',
    async leagues => {
      published(LAST)
      const error = await failure(read(sourcesOf(), LAST, leagues))
      expect(error).toBeInstanceOf(z.ZodError)
      expect(dispatched).toHaveLength(0)
    },
  )

  test('a league listed twice returns its markets once', async () => {
    published(LAST)
    const result = await read(sourcesOf(), LAST, ['Standard', 'Standard'])
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets).toHaveLength(2)
  })

  test('an hour that has not started is refused at hour before any request', async () => {
    const error = await failure(read(sourcesOf(), H + 3600))
    expect(error).toBeInstanceOf(z.ZodError)
    expect((error as z.ZodError).issues.map(issue => issue.path)).toEqual([
      ['hour'],
    ])
    expect(dispatched).toHaveLength(0)
  })

  test('the current hour is asked (and reads as not-published)', async () => {
    unpublished(H)
    expect(await read(sourcesOf(), H)).toMatchObject({
      status: 'not-published',
    })
    expect(dispatched).toHaveLength(1)
  })

  test('an hour off the hour is refused before any request', async () => {
    const error = await failure(read(sourcesOf(), LAST + 60))
    expect(error).toBeInstanceOf(z.ZodError)
    expect(dispatched).toHaveLength(0)
  })

  test('a 200 that breaks the schema throws SourceSchemaError and remembers nothing', async () => {
    const sources = sourcesOf()
    reply(LAST, 200, JSON.stringify({ next_change_id: LAST, market: [] }), 2)
    expect(await failure(read(sources, LAST))).toBeInstanceOf(SourceSchemaError)
    expect(await failure(read(sources, LAST), 5000)).toBeInstanceOf(
      SourceSchemaError,
    )
  })

  test('ggg.ts exports nothing that takes a range of hours', async () => {
    expect(Object.keys(await import('./ggg.ts')).sort()).toEqual([
      'currentHour',
      'exchangeHourResponse',
      'fetchExchangeHour',
      'ggg',
      'isNotPublished',
      'lastCompleteHour',
    ])
  })
})

describe('ggg usage policy', () => {
  test('one call sends one GET to the hour on web.poecdn.com', async () => {
    published(LAST)
    await read(sourcesOf(), LAST)
    expect(dispatched.map(each => each.path)).toEqual([pathOf(LAST)])
  })

  test('a ggg request carries the contact User-Agent', async () => {
    published(LAST)
    await read(sourcesOf(), LAST)
    expect(dispatched[0]?.headers['user-agent']).toContain(CONTACT)
  })

  test('no ggg request carries an Authorization header', async () => {
    published(LAST)
    await read(sourcesOf(), LAST)
    expect(dispatched[0]?.headers).not.toHaveProperty('authorization')
  })

  test('a 404 with a 1 MB HTML body keeps 1,024 bytes on the error and logs none of it', async () => {
    reply(LAST, 404, `<html>${'needle-'.repeat(150_000)}</html>`)
    const error = await failure(read(sourcesOf(), LAST))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect((error as SourceResponseError).body).toHaveLength(1024)
    const logger = createLogger(
      { level: 'info', nodeEnv: 'production', secrets: {} },
      out.stream,
    )
    logger.error({ err: error }, 'ggg read failed')
    const failed = out.lines().find(line => line.msg === 'ggg read failed')
    expect(failed?.err).toMatchObject({ status: 404 })
    expect(out.text()).not.toContain('needle-')
  })

  test('not-published sends exactly one request and never asks the hour before', async () => {
    unpublished(H)
    await read(sourcesOf(), H)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(dispatched.map(each => each.path)).toEqual([pathOf(H)])
  })

  test('an hour with no etag or last-modified read again before 1 h is a hit; at 1 h it is fetched again with no conditional header', async () => {
    const sources = sourcesOf()
    published(LAST, TWO_LEAGUES, 2)
    expect(await read(sources, LAST)).toMatchObject({ cache: 'miss' })
    vi.setSystemTime(NOW + 3_600_000 - 1)
    expect(await read(sources, LAST)).toMatchObject({ cache: 'hit' })
    vi.setSystemTime(NOW + 3_600_000)
    expect(await read(sources, LAST)).toMatchObject({ cache: 'miss' })
    expect(dispatched).toHaveLength(2)
    expect(dispatched[1]?.headers).not.toHaveProperty('if-none-match')
    expect(dispatched[1]?.headers).not.toHaveProperty('if-modified-since')
  })

  test('an hour over the cache cap is still answered and the miss is logged', async () => {
    const client = makeClient(100)
    const sources = sourcesOf(client)
    published(LAST, TWO_LEAGUES, 2)
    const first = await read(sources, LAST)
    const second = await settle(read(sources, LAST), 5000)
    expect(first).toMatchObject({ status: 'published', cache: 'miss' })
    expect(second).toMatchObject({
      ok: true,
      value: { status: 'published', cache: 'miss' },
    })
    expect(dispatched).toHaveLength(2)
    const warned = out
      .lines()
      .filter(
        line => line.msg === 'http cache entry over the size cap, not stored',
      )
    expect(warned).toHaveLength(2)
    for (const line of warned) {
      expect(line).toMatchObject({
        source: 'ggg',
        endpoint: 'currency-exchange',
        maxEntryBytes: 100,
      })
    }
    await client.close()
  })

  test('two hours started together start 5000 ms apart', async () => {
    const sources = sourcesOf()
    published(LAST)
    published(LAST - 3600)
    await settle(
      Promise.all([read(sources, LAST), read(sources, LAST - 3600)]),
      5000,
    )
    expect(dispatched.map(each => each.at - NOW)).toEqual([0, 5000])
  })

  test('a 404 for each of two hours is one request each, never retried', async () => {
    const sources = sourcesOf()
    unpublished(H)
    reply(LAST, 404, '<html>no</html>')
    await read(sources, H)
    await failure(read(sources, LAST), 20_000)
    expect(dispatched.map(each => each.path)).toEqual([pathOf(H), pathOf(LAST)])
  })
})

describe('a full-size hour', () => {
  const recorded = recordedFixture(RECORDED_HOUR)
  const SEED = recorded.body

  test('a 1,900-market hour of about 1.5 MB built from the fixture is validated and stored by the memory cache', async () => {
    const body = fullSizeHour(SEED)
    expect(body.byteLength).toBeGreaterThanOrEqual(1.4 * 1024 * 1024)
    expect(body.byteLength).toBeLessThanOrEqual(5 * 1024 * 1024)
    reply(LAST, 200, body.toString('utf8'))
    const sources = sourcesOf()
    const result = await read(sources, LAST, recorded.leagues)
    expect(result).toMatchObject({ status: 'published', cache: 'miss' })
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets).toHaveLength(1900)
    expect(await read(sources, LAST, recorded.leagues)).toMatchObject({
      cache: 'hit',
    })
    expect(dispatched).toHaveLength(1)
  })

  test('every pair of the built hour is distinct and the body matches the schema', () => {
    const raw = JSON.parse(fullSizeHour(SEED).toString('utf8')) as {
      markets: { market_pair: string[] }[]
    }
    const pairs = new Set(raw.markets.map(m => m.market_pair.join('|')))
    expect(pairs.size).toBe(1900)
    expect(exchangeHourResponse.parse(raw).markets).toHaveLength(1900)
  })

  test('a seed with short item names still builds 1,900 distinct markets of at least 1.5 MB', () => {
    const short = Buffer.from(hourBody([rawMarket('Standard', ['a', 'b'])]))
    const body = fullSizeHour(short)
    expect(body.byteLength).toBeGreaterThanOrEqual(1_500_000)
    const hour = exchangeHourResponse.parse(JSON.parse(body.toString('utf8')))
    expect(new Set(hour.markets.map(m => m.pair.join('|'))).size).toBe(1900)
  })
})

describe('ggg registration', () => {
  test('the adapters list that @poe2/sources exports holds ggg, and index.ggg is the adapter', () => {
    expect(index.adapters).toContain(ggg)
    expect(index.ggg).toBe(ggg)
    expect(index.fetchExchangeHour).toBe(fetchExchangeHour)
  })

  test('defaultSources no longer has ggg', () => {
    expect(Object.keys(defaultSources)).not.toContain('ggg')
  })

  test('the raw store registry accepts ggg currency-exchange', () => {
    expect(() => {
      rawRegistry.check('ggg', 'currency-exchange')
    }).not.toThrow()
  })

  test('the server’s Sources over every adapter can be passed to fetchExchangeHour', async () => {
    const client = createHttpClient<SourceName>({
      config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings(adapters),
      dispatcher: agent,
    })
    const sources: Sources<SourceName> = createSources(client)
    published(LAST)
    expect(await read(sources, LAST)).toMatchObject({ status: 'published' })
    await client.close()
  })
})

describe('ggg recorded fixtures', () => {
  const hour = recordedFixture(RECORDED_HOUR)
  const missing = recordedFixture(RECORDED_NOT_PUBLISHED)
  let open: ReplayClient<'ggg'>[]
  let dir: string

  beforeEach(async () => {
    open = []
    dir = await mkdtemp(join(tmpdir(), 'poe2-ggg-'))
  })

  afterEach(async () => {
    for (const client of open) await client.close()
    await rm(dir, { recursive: true, force: true })
  })

  async function replayed(file: string) {
    const client = await replayClient(file, { adapters: [ggg] })
    open.push(client)
    return createSources(client.http)
  }

  function readRecorded(
    sources: Sources<'ggg'>,
    fixture: ReturnType<typeof recordedFixture>,
    leagues = fixture.leagues.length > 0 ? fixture.leagues : ['Standard'],
  ) {
    return fetchExchangeHour(
      sources,
      { hour: fixture.hour, leagues },
      { now: () => fixture.recordedAt.getTime() },
    )
  }

  async function withBody(
    file: string,
    edit: (body: Record<string, unknown>) => unknown,
  ): Promise<string> {
    const stored = JSON.parse(await readFile(fixturePath(file), 'utf8')) as {
      snapshot: { responses: { body: string }[] }
    }[]
    const response = stored[0]?.snapshot.responses[0]
    if (response === undefined) throw new Error('no recorded response')
    const body = JSON.parse(
      Buffer.from(response.body, 'base64').toString('utf8'),
    ) as Record<string, unknown>
    response.body = Buffer.from(JSON.stringify(edit(body))).toString('base64')
    const target = join(dir, 'edited.json')
    await writeFile(target, JSON.stringify(stored))
    return target
  }

  test('the recorded hour replays as published with at most 6 markets, each with two sides keyed by its pair', async () => {
    const result = await readRecorded(await replayed(RECORDED_HOUR), hour)
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets.length).toBeGreaterThan(0)
    expect(result.markets.length).toBeLessThanOrEqual(6)
    for (const market of result.markets) {
      expect(market.sides.map(side => side.item)).toEqual(market.pair)
    }
  })

  test('the recorded hour still holds two public leagues', () => {
    expect(hour.leagues).toHaveLength(2)
    for (const league of hour.leagues) expect(league).not.toMatch(/\(PL\d+\)$/)
  })

  test('the recorded hour filtered to its first league keeps only that league’s markets', async () => {
    const [first] = hour.leagues
    if (first === undefined) throw new Error('no league recorded')
    const result = await readRecorded(await replayed(RECORDED_HOUR), hour, [
      first,
    ])
    if (result.status !== 'published') throw new Error('not published')
    expect(result.markets.length).toBeGreaterThan(0)
    expect(new Set(result.markets.map(market => market.league))).toEqual(
      new Set([first]),
    )
  })

  test('the recorded hour carries no etag or last-modified, so the cache cannot revalidate it', async () => {
    const [stored] = JSON.parse(
      await readFile(fixturePath(RECORDED_HOUR), 'utf8'),
    ) as { snapshot: { responses: { headers: Record<string, unknown> }[] } }[]
    const headers = stored?.snapshot.responses[0]?.headers
    expect(headers).toBeDefined()
    const names = Object.keys(headers ?? {}).map(name => name.toLowerCase())
    expect(names).toContain('content-type')
    expect(names).not.toContain('etag')
    expect(names).not.toContain('last-modified')
  })

  test('the recorded hour is the last complete hour when it was recorded', () => {
    expect(hour.hour).toBe(lastCompleteHour(hour.recordedAt))
  })

  test('the recorded 404 replays as not-published', async () => {
    expect(
      await readRecorded(await replayed(RECORDED_NOT_PUBLISHED), missing),
    ).toEqual({
      status: 'not-published',
      hour: missing.hour,
      retryAt: new Date(missing.recordedAt.getTime() + 60_000),
    })
  })

  test('the recorded 404 is for the hour that was current when it was recorded', () => {
    expect(missing.hour).toBe(currentHour(missing.recordedAt))
  })

  test.each([RECORDED_HOUR, RECORDED_NOT_PUBLISHED])(
    'no ggg fixture holds a private league name or more than 6 markets (%s)',
    file => {
      const { body } = recordedFixture(file)
      const text = body.toString('utf8')
      expect(text).not.toContain('(PL')
      expect(
        (JSON.parse(text) as { markets: unknown[] }).markets.length,
      ).toBeLessThanOrEqual(6)
      expect(body.byteLength).toBeLessThan(10_000)
    },
  )

  test.each([
    [
      'markets renamed to market',
      ({ markets, ...rest }: Record<string, unknown>) => ({
        ...rest,
        market: markets,
      }),
    ],
    [
      'volume_traded renamed in every market',
      (body: Record<string, unknown>) => ({
        ...body,
        markets: (body.markets as Record<string, unknown>[]).map(
          ({ volume_traded, ...market }) => ({
            ...market,
            volume: volume_traded,
          }),
        ),
      }),
    ],
  ])(
    'a renamed field in the recorded hour throws SourceSchemaError (%s)',
    async (_name, edit) => {
      const file = await withBody(RECORDED_HOUR, edit)
      const error = await readRecorded(await replayed(file), hour).catch(
        (caught: unknown) => caught,
      )
      expect(error).toBeInstanceOf(SourceSchemaError)
    },
  )

  test('the recorded 404 with another next_change_id is an error, not not-published', async () => {
    const file = await withBody(RECORDED_NOT_PUBLISHED, body => ({
      ...body,
      next_change_id: missing.hour - 3600,
    }))
    const error = await readRecorded(await replayed(file), missing).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 404 })
  })
})

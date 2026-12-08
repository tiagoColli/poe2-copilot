import {
  createHttpClient,
  createLogger,
  RateLimitWaitError,
  type HttpClient,
} from '@poe2/core'
import { MockAgent } from 'undici'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { sourceSettings } from './define.ts'
import {
  SourceRefusedError,
  SourceResponseError,
  SourceSchemaError,
} from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import { rawRegistry } from './raw-datasets.ts'
import { createSources } from './sources.ts'
import { replayClient } from './test-replay.ts'
import { trade2 } from './trade2.ts'

const URL_PATH = '/api/trade2/data/leagues'

describe('trade2 adapter', () => {
  test('is local only, with valid settings', () => {
    expect(trade2.localOnly).toBe(true)
    expect(sourceSettings([trade2])).toEqual({
      trade2: {
        origin: 'https://www.pathofexile.com',
        rules: [{ hits: 1, periodS: 5, restrictS: 0 }],
        retryOn429: false,
        cacheTtlMs: 300_000,
      },
    })
  })

  test('the leagues url is inside the origin', () => {
    const url = trade2.endpoints.leagues.url({})
    expect(url).toBe('https://www.pathofexile.com/api/trade2/data/leagues')
    expect(new URL(url).origin).toBe(trade2.origin)
  })

  test('is in the adapter list, names unique', () => {
    const names = adapters.map(adapter => adapter.name)
    expect(names).toContain('trade2')
    expect(new Set(names).size).toBe(names.length)
  })

  test('a hosted process refuses it before any request', async () => {
    const getCached = vi.fn()
    const http = {
      getCached,
      request: vi.fn(),
    } as unknown as SourceHttp<'trade2'>
    const sources = createSources(http, { hosted: true })
    await expect(sources.fetch(trade2, 'leagues', {})).rejects.toBeInstanceOf(
      SourceRefusedError,
    )
    expect(getCached).not.toHaveBeenCalled()
  })

  test('the recorded leagues replay as poe2 entries', async () => {
    const client = await replayClient('trade2/leagues.json', {
      adapters: [trade2],
    })
    try {
      const result = await fetchSource(client.http, trade2, 'leagues', {})
      expect(result.data.result.length).toBeGreaterThanOrEqual(1)
      for (const league of result.data.result) {
        expect(league.realm).toBe('poe2')
        expect(league.id).not.toBe('')
      }
    } finally {
      await client.close()
    }
  })

  test('an id of 100 characters and a list of 200 are accepted', () => {
    const body = {
      result: Array.from({ length: 200 }, (_, i) => ({
        id: String(i).padEnd(100, 'x'),
        realm: 'poe2',
        text: 'x',
      })),
    }
    expect(trade2.endpoints.leagues.response.safeParse(body).success).toBe(true)
  })

  test('the raw store accepts trade2 leagues', () => {
    expect(() => {
      rawRegistry.check('trade2', 'leagues')
    }).not.toThrow()
  })
})

describe('trade2 leagues through the real client', () => {
  let agent: MockAgent
  let http: HttpClient<'trade2'>

  beforeEach(() => {
    agent = new MockAgent()
    agent.disableNetConnect()
    http = createHttpClient<'trade2'>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([trade2]),
      dispatcher: agent,
    })
  })

  afterEach(async () => {
    await agent.close()
  })

  test('a 429 on trade2 leagues is sent once and throws RateLimitWaitError', async () => {
    agent
      .get('https://www.pathofexile.com')
      .intercept({ path: URL_PATH, method: 'GET' })
      .reply(429, '', { headers: { 'retry-after': '5' } })
    const error = await fetchSource(http, trade2, 'leagues', {}).catch(
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ reason: '429' })
    expect((error as RateLimitWaitError).neededMs).toBeGreaterThan(3000)
    expect((error as RateLimitWaitError).neededMs).toBeLessThanOrEqual(5000)
    agent.assertNoPendingInterceptors()
  })

  test.each([
    ['an empty list', { result: [] }],
    ['an error body', { error: { code: 1, message: 'nope' } }],
    ['an empty id', { result: [{ id: '', realm: 'poe2', text: '' }] }],
    [
      'an id over 100 characters',
      { result: [{ id: 'x'.repeat(101), realm: 'poe2', text: 'x' }] },
    ],
    [
      'an id with a control character',
      { result: [{ id: 'Bad\u0000Name', realm: 'poe2', text: 'x' }] },
    ],
    [
      'more than 200 leagues',
      {
        result: Array.from({ length: 201 }, (_, i) => ({
          id: `League ${String(i)}`,
          realm: 'poe2',
          text: 'x',
        })),
      },
    ],
  ])('%s is a SourceSchemaError', async (_name, body) => {
    agent
      .get('https://www.pathofexile.com')
      .intercept({ path: URL_PATH, method: 'GET' })
      .reply(200, JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      })
    await expect(
      fetchSource(http, trade2, 'leagues', {}),
    ).rejects.toBeInstanceOf(SourceSchemaError)
  })
})

const HASH = 'a'.repeat(64)
const REAL_ID =
  'H4sIAAAAAAAAA-1VW2_bNhT-K4GeZYOURFEClj3EQ7MCa5E1SYdhGAxappVPpEhRkh0jyH_fR1HOnLR2swEFhm0PJGVzHPOc8325Zzp2zOWlZXUttlmDAJxMuUnZiymb8jwqTYI4vV-O6o8q41yxrz9VYKXgtqjMTtYIlnd5xptiNlZItRg6luB0nQx5W9FZcRJ8Y6kvpDqxlWvQ6fMFLhpuODrs4C3AzV7kC56_f7Ltu4hhsCCEj8mDECxs9dpxMGoNoiyVwtQpPIFhNw9hk_JiYwAJZVLIN7MMLPZ5hLWFB2xmcSZQbr6W2c1x2K0oyE2Rea0S1nzmCBQQHz8Mo5QgvoJoV3mXJNk4nH7B1Zr2mEk-mMUzKb3PAmgXHLKj-NHGg7JQU2gv94dmFSdEbpIX_OrAbMd5S_O0cC9bLdKKA5TqOu3d6n_JYGqXmY_SvLTEO1bX4Syd8ghaOTwubMDV6OnfOoXHZ7KP8-p4xj7zFPNa3p7yVAbn47zrN6o-5c8m3vCTwYm_VqT6Z-YF7P3BZGaTjh9Xw_cHVcGqSgXyHx5h35EE7iJvQUcCoLBz7ZtH-nkwoF2FFTD8t4F5CuWYjRmN5_NOtgjb-nXXBWhf8KgBsR6WbcJvIDDXNIBTfHVr_rkS30y-Gh1d4iuQKs9TTCLp0kUV7J84nGgp_Q9fSJiqazF4EbUhHmfILUi8fRvuMsqJsHuNS3DCaB3P1QF-0LPiqtBBHMqZpfgnOhqj-CtM0mV-iEkY2h_YtOYqeh4NgF6vbOzHrPGD6v9QX0gfcjf_AL1MUYkRCwAA'

const Params = {
  search: (over: Record<string, unknown> = {}) => ({
    league: 'Standard',
    body: { query: { status: { option: 'securable' as const } } },
    ...over,
  }),
}

function stubHttp() {
  const getCached = vi.fn()
  const request = vi.fn()
  return {
    getCached,
    request,
    http: { getCached, request } as unknown as SourceHttp<'trade2'>,
  }
}

describe('trade2 search and fetch params', () => {
  const bodyWith = (query: unknown, extra: Record<string, unknown> = {}) => ({
    league: 'Standard',
    body: { query, ...extra },
  })
  const status = (option: string) => ({ status: { option } })

  test.each([
    ['SP1 no query', { league: 'Standard', body: {} }],
    ['SP2 no status', bodyWith({})],
    ['SP3 status instant', bodyWith(status('instant'))],
    ['SP5 sort not an object', bodyWith(status('any'), { sort: 'price' })],
    ['SP7 empty league', { ...Params.search(), league: '' }],
    ['SP7 league of 101', { ...Params.search(), league: 'x'.repeat(101) }],
    [
      'SP7 control in league',
      { ...Params.search(), league: 'Bad\u0000League' },
    ],
    ['SP9 no league', { body: Params.search().body }],
  ])('SP: %s is refused before any request', async (_name, params) => {
    const { http, getCached, request } = stubHttp()
    await expect(
      fetchSource(http, trade2, 'search', params as never),
    ).rejects.toBeInstanceOf(z.ZodError)
    expect(getCached).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })

  test.each(['available', 'securable', 'online', 'onlineleague', 'any'])(
    'SP4: status %s is accepted',
    option => {
      expect(
        trade2.endpoints.search.params.safeParse(bodyWith(status(option)))
          .success,
      ).toBe(true)
    },
  )

  test('SP6: unknown keys are kept in the body', () => {
    const parsed = trade2.endpoints.search.params.parse(
      bodyWith({ ...status('any'), stats: [{ type: 'and' }] }, { extra: 1 }),
    )
    expect(trade2.endpoints.search.body?.(parsed)).toEqual({
      query: { status: { option: 'any' }, stats: [{ type: 'and' }] },
      extra: 1,
    })
  })

  test('SP8: a body JSON cannot represent throws before any request', async () => {
    const { http, request } = stubHttp()
    await expect(
      fetchSource(
        http,
        trade2,
        'search',
        bodyWith({ ...status('any'), stats: BigInt(1) }) as never,
      ),
    ).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  test.each([
    ['FP1 0 hashes', { queryId: 'Ab3', hashes: [] }],
    ['FP2 11 hashes', { queryId: 'Ab3', hashes: Array(11).fill(HASH) }],
    ...['a,b', 'a/b', 'a?b'].map(h => [
      `FP3 hash ${h}`,
      { queryId: 'Ab3', hashes: [h] },
    ]),
    ['FP4 empty id', { queryId: '', hashes: [HASH] }],
    ...['a&b', 'a,b', 'a/b', 'a?b'].map(q => [
      `FP4 id ${q}`,
      { queryId: q, hashes: [HASH] },
    ]),
    ['FP4 id of 4097', { queryId: 'a'.repeat(4097), hashes: [HASH] }],
  ] as [string, unknown][])(
    '%s is refused before any request',
    async (_name, params) => {
      const { http, getCached } = stubHttp()
      await expect(
        fetchSource(http, trade2, 'fetch', params as never),
      ).rejects.toBeInstanceOf(z.ZodError)
      expect(getCached).not.toHaveBeenCalled()
    },
  )

  test('FP5, FP6: 10 hashes and a real 158-char id are accepted', () => {
    const { params } = trade2.endpoints.fetch
    expect(REAL_ID).toMatch(/[-_]/)
    expect(
      params.safeParse({ queryId: REAL_ID, hashes: Array(10).fill(HASH) })
        .success,
    ).toBe(true)
  })
})

describe('trade2 search and fetch URLs', () => {
  test('U1: the league is URL-encoded from the params', () => {
    const { search } = trade2.endpoints
    const url = (league: string) =>
      search.url({ league, body: Params.search().body })
    expect(url('Forbidden Rites')).toBe(
      'https://www.pathofexile.com/api/trade2/search/poe2/Forbidden%20Rites',
    )
    expect(url('HC Forbidden Rites')).toContain('/poe2/HC%20Forbidden%20Rites')
    expect(url('Standard')).toMatch(/\/poe2\/Standard$/)
    expect(new URL(url('Standard')).origin).toBe(trade2.origin)
  })

  test('U2: the fetch URL joins hashes and puts the query id after', () => {
    expect(
      trade2.endpoints.fetch.url({
        queryId: 'H4s-I_x',
        hashes: ['a', 'b', 'c'],
      }),
    ).toBe('https://www.pathofexile.com/api/trade2/fetch/a,b,c?query=H4s-I_x')
  })
})

describe('trade2 search and fetch through the real client', () => {
  let agent: MockAgent
  let http: HttpClient<'trade2'>
  const SEARCH_PATH = '/api/trade2/search/poe2/Standard'
  const FETCH_PATH = `/api/trade2/fetch/${HASH}?query=Ab3`

  beforeEach(() => {
    agent = new MockAgent()
    agent.disableNetConnect()
    http = createHttpClient<'trade2'>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([trade2]),
      dispatcher: agent,
    })
  })

  afterEach(async () => {
    await agent.close()
  })

  function reply(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    status = 200,
  ) {
    agent
      .get('https://www.pathofexile.com')
      .intercept({ path, method })
      .reply(status, JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      })
  }

  const search = () =>
    fetchSource(http, trade2, 'search', Params.search() as never)
  const fetchOne = () =>
    fetchSource(http, trade2, 'fetch', { queryId: 'Ab3', hashes: [HASH] })

  test('U3: the POST sends JSON, exactly the body', async () => {
    let seen: { body: unknown; type: unknown } | undefined
    agent
      .get('https://www.pathofexile.com')
      .intercept({ path: SEARCH_PATH, method: 'POST' })
      .reply(
        200,
        opts => {
          seen = {
            body: opts.body,
            type: (opts.headers as Record<string, string>)['content-type'],
          }
          return JSON.stringify({ id: 'Ab3', result: [], total: 0 })
        },
        { headers: { 'content-type': 'application/json' } },
      )
    await search()
    expect(seen?.type).toBe('application/json')
    expect(seen?.body).toBe(JSON.stringify(Params.search().body))
  })

  test.each([
    [
      'SR1 a real id and three hashes',
      {
        id: REAL_ID,
        result: [HASH, HASH, HASH],
        total: 254,
        inexact: true,
        complexity: 3,
      },
    ],
    ['SR2 no results', { id: 'Ab3', result: [], total: 0 }],
  ])('%s is parsed', async (_name, body) => {
    reply('POST', SEARCH_PATH, body)
    const result = await search()
    expect(result.data.total).toBe(body.total)
  })

  test.each([
    ['SR3 an error body', { error: { code: 2, message: 'Invalid query' } }],
    [
      'SR4 101 hashes',
      { id: 'Ab3', result: Array(101).fill(HASH), total: 101 },
    ],
    ['SR5 a number hash', { id: 'Ab3', result: [123], total: 1 }],
    ['SR5 a comma hash', { id: 'Ab3', result: ['a,b'], total: 1 }],
    ['SR6 negative total', { id: 'Ab3', result: [], total: -1 }],
    ['SR6 fractional total', { id: 'Ab3', result: [], total: 1.5 }],
    ['SR6 no total', { id: 'Ab3', result: [] }],
    ['SR7 empty id', { id: '', result: [], total: 0 }],
    ['SR7 id with &', { id: 'a&b', result: [], total: 0 }],
    ['SR7 id of 4097', { id: 'a'.repeat(4097), result: [], total: 0 }],
  ])('%s is a SourceSchemaError', async (_name, body) => {
    reply('POST', SEARCH_PATH, body)
    await expect(search()).rejects.toBeInstanceOf(SourceSchemaError)
  })

  test('SR8: a 400 is a SourceResponseError carrying the text', async () => {
    reply('POST', SEARCH_PATH, { error: { message: 'Invalid query' } }, 400)
    const error = await search().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 400 })
    expect((error as SourceResponseError).body).toContain('Invalid query')
  })

  const result = (over: Record<string, unknown> = {}) => ({
    id: HASH,
    listing: {
      method: 'psapi',
      indexed: '2026-12-08T00:01:50Z',
      price: { type: '~b/o', amount: 20, currency: 'exalted' },
      fee: 11707,
      account: { name: 'A#1', online: null },
    },
    item: {
      explicitMods: [
        {
          description: '+1 to Life',
          domain: 'explicit',
          hash: 'stat.explicit.stat_1',
        },
      ],
    },
    ...over,
  })
  const withListing = (over: Record<string, unknown>) =>
    result({ listing: { ...result().listing, ...over } })

  test.each([
    ['FR1 a full result', [result()]],
    ['FR2 nulls kept', [null, result(), null]],
    ['FR7 no price', [withListing({ price: undefined })]],
    ['FR7 null price', [withListing({ price: null })]],
    ['FR8 odd fee', [withListing({ fee: 'x' })]],
    [
      'FR10 a mod without hash',
      [
        result({
          item: {
            desecratedMods: [{ description: 'x', domain: 'desecrated' }],
          },
        }),
      ],
    ],
    [
      'FR11 odd pseudoMods',
      [result({ item: { pseudoMods: [{ text: 'x' }] } })],
    ],
    [
      'online false',
      [withListing({ account: { name: 'A#1', online: false } })],
    ],
  ])('%s is parsed', async (_name, list) => {
    reply('GET', FETCH_PATH, { result: list })
    const parsed = await fetchOne()
    expect(parsed.data.result).toHaveLength(list.length)
  })

  test.each([
    ['FR3 a bad date', [withListing({ indexed: 'not a date' })]],
    [
      'FR4 empty seller',
      [withListing({ account: { name: '', online: null } })],
    ],
    ['FR4 no seller', [withListing({ account: undefined })]],
    [
      'FR5 online yes',
      [withListing({ account: { name: 'A#1', online: 'yes' } })],
    ],
    [
      'FR6 amount a string',
      [withListing({ price: { amount: 'one', currency: 'x' } })],
    ],
    ['FR9 string mods', [result({ item: { explicitMods: ['+10 to life'] } })]],
  ])('%s is a SourceSchemaError', async (_name, list) => {
    reply('GET', FETCH_PATH, { result: list })
    await expect(fetchOne()).rejects.toBeInstanceOf(SourceSchemaError)
  })

  test('FR12: an error body with 200 is a SourceSchemaError', async () => {
    reply('GET', FETCH_PATH, { error: { code: 1, message: 'x' } })
    await expect(fetchOne()).rejects.toBeInstanceOf(SourceSchemaError)
  })
})

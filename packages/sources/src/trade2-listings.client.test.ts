import {
  createHttpClient,
  createLogger,
  createMemoryHttpCacheStore,
  RateLimitWaitError,
  type Clock,
} from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { sourceSettings } from './define.ts'
import { SourceRefusedError } from './errors.ts'
import { createSources, type Sources } from './sources.ts'
import { trade2 } from './trade2.ts'
import { searchListings } from './trade2-listings.ts'

const ORIGIN = 'https://www.pathofexile.com'
const SEARCH_PATH = '/api/trade2/search/poe2/L'
const BODY = { query: { status: { option: 'securable' as const } } }
const H = (c: string) => c.repeat(64)
const RULES = { 'x-rate-limit-rules': 'Ip' }
const SEARCH_LIMITS = {
  ...RULES,
  'x-rate-limit-policy': 'trade-search-request-limit',
  'x-rate-limit-ip': '2:10:60',
}
const FETCH_LIMITS = {
  ...RULES,
  'x-rate-limit-policy': 'trade-fetch-request-limit',
  'x-rate-limit-ip': '12:4:10',
}

function steppingClock() {
  let now = 1_000_000
  const sleeps: number[] = []
  const clock: Clock = {
    now: () => now,
    sleep: ms => {
      sleeps.push(ms)
      now += ms
      return Promise.resolve()
    },
  }
  return { clock, sleeps, at: () => now - 1_000_000 }
}

function listing(id: string) {
  return {
    id,
    listing: {
      method: 'psapi',
      indexed: '2026-12-08T00:00:00Z',
      price: { amount: 1, currency: 'exalted' },
      account: { name: 'S#1', online: null },
    },
    item: {},
  }
}

let agent: MockAgent
let out: Capture
let time: ReturnType<typeof steppingClock>
let sources: Sources<'trade2'>
let sent: string[]

beforeEach(() => {
  agent = new MockAgent()
  agent.disableNetConnect()
  out = capture()
  time = steppingClock()
  sent = []
  const http = createHttpClient<'trade2'>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
    logger: createLogger(
      { level: 'trace', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources: sourceSettings([trade2]),
    dispatcher: agent,
    clock: time.clock,
    cache: { store: createMemoryHttpCacheStore() },
  })
  sources = createSources(http)
})

afterEach(async () => {
  await agent.close()
})

function reply(
  method: 'GET' | 'POST',
  path: string,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method })
    .reply(
      status,
      () => {
        sent.push(`${method} ${path}`)
        return JSON.stringify(body)
      },
      { headers: { 'content-type': 'application/json', ...headers } },
    )
}

const fetchPath = (hashes: string[], query = 'q1') =>
  `/api/trade2/fetch/${hashes.join(',')}?query=${query}`
const searchBody = (hashes: string[]) => ({
  id: 'q1',
  result: hashes,
  total: hashes.length,
})

const search = () =>
  sources.fetch(trade2, 'search', { league: 'L', body: BODY })
const fetchOf = (hashes: string[]) =>
  sources.fetch(trade2, 'fetch', { queryId: 'q1', hashes })

describe('trade2 search and fetch through the real client', () => {
  test('C1: search and fetch end on separate policies learned from the headers', async () => {
    reply('POST', SEARCH_PATH, 200, searchBody([H('a')]), SEARCH_LIMITS)
    reply(
      'GET',
      fetchPath([H('a')]),
      200,
      { result: [listing(H('a'))] },
      FETCH_LIMITS,
    )
    reply('POST', SEARCH_PATH, 200, searchBody([H('b')]), SEARCH_LIMITS)
    reply(
      'GET',
      fetchPath([H('b')]),
      200,
      { result: [listing(H('b'))] },
      FETCH_LIMITS,
    )
    await search()
    await fetchOf([H('a')])
    await search()
    await fetchOf([H('b')])
    expect(time.sleeps).toEqual([5000, 6000])
    const policies = out
      .lines()
      .filter(line => line.msg === 'http request')
      .map(line => [line.endpoint, line.policy])
    expect(policies).toEqual([
      ['search', 'trade-search-request-limit'],
      ['fetch', 'trade-fetch-request-limit'],
      ['search', 'trade-search-request-limit'],
      ['fetch', 'trade-fetch-request-limit'],
    ])
  })

  test('C2: a 429 on search stops the call with the wait', async () => {
    reply('POST', SEARCH_PATH, 429, {}, { 'retry-after': '5' })
    const error = await search().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ reason: '429', neededMs: 5000 })
    expect(sent).toEqual([`POST ${SEARCH_PATH}`])
  })

  test('C3: a 429 on fetch stops the call, no retry', async () => {
    reply('GET', fetchPath([H('a')]), 429, {}, { 'retry-after': '5' })
    const error = await fetchOf([H('a')]).catch((e: unknown) => e)
    expect(error).toMatchObject({ reason: '429', neededMs: 5000 })
    expect(sent).toHaveLength(1)
  })

  test('C4: after a short block the same search waits it out, then sends', async () => {
    reply('POST', SEARCH_PATH, 429, {}, { 'retry-after': '5' })
    reply('POST', SEARCH_PATH, 200, searchBody([H('a')]))
    await search().catch(() => undefined)
    await search()
    expect(time.sleeps).toEqual([5000])
    expect(sent).toHaveLength(2)
  })

  test('C5: after a long block any call fails at once and sends nothing', async () => {
    reply('POST', SEARCH_PATH, 429, {}, { 'retry-after': '120' })
    await search().catch(() => undefined)
    const error = await search().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ reason: 'wait' })
    expect(sent).toHaveLength(1)
    expect(time.sleeps).toEqual([])
  })

  test('C7: a repeated searchListings within 5 minutes sends no request', async () => {
    const hashes = [H('a'), H('b')]
    reply('POST', SEARCH_PATH, 200, searchBody(hashes))
    reply('GET', fetchPath(hashes), 200, {
      result: hashes.map(listing),
    })
    const now = () => time.clock.now()
    const first = await searchListings(
      sources,
      { league: 'L', body: BODY },
      { now },
    )
    const before = sent.length
    const second = await searchListings(
      sources,
      { league: 'L', body: BODY },
      { now },
    )
    expect(before).toBe(2)
    expect(sent).toHaveLength(2)
    expect(second.cache).toBe('hit')
    expect(second.listings).toEqual(first.listings)
  })
})

describe('trade2 on a hosted process', () => {
  test('C6: a hosted process refuses search, fetch and searchListings before any request', async () => {
    const http = createHttpClient<'trade2'>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([trade2]),
      dispatcher: agent,
    })
    const hosted = createSources(http, { hosted: true })
    await expect(
      hosted.fetch(trade2, 'search', { league: 'L', body: BODY }),
    ).rejects.toBeInstanceOf(SourceRefusedError)
    await expect(
      hosted.fetch(trade2, 'fetch', { queryId: 'q1', hashes: [H('a')] }),
    ).rejects.toBeInstanceOf(SourceRefusedError)
    await expect(
      searchListings(hosted, { league: 'L', body: BODY }),
    ).rejects.toBeInstanceOf(SourceRefusedError)
    expect(sent).toEqual([])
  })
})

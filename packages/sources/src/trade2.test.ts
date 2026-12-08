import {
  createHttpClient,
  createLogger,
  RateLimitWaitError,
  type HttpClient,
} from '@poe2/core'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { sourceSettings } from './define.ts'
import { SourceRefusedError, SourceSchemaError } from './errors.ts'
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

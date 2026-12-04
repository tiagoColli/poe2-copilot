import {
  createHttpClient,
  createLogger,
  HttpAuthError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
  type HttpClient,
} from '@poe2/core'
import { createMemoryHttpCacheStore } from '@poe2/core/http-cache-testing'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from 'vitest'
import { z } from 'zod'
import { defineEndpoint, defineSource, sourceSettings } from './define.ts'
import { SourceResponseError, SourceSchemaError } from './errors.ts'
import { fetchSource } from './fetch.ts'

const ORIGIN = 'https://s.test'
const MINUTE = 60_000
const row = z.object({ id: z.string(), name: z.string() })
const GOOD = [{ id: 'a', name: 'A' }]

function endpoints() {
  return {
    list: defineEndpoint({
      params: z.object({}),
      url: () => `${ORIGIN}/list`,
      response: z.array(row).min(1),
    }),
    item: defineEndpoint({
      params: z.object({ id: z.string() }),
      url: params => `${ORIGIN}/item?id=${encodeURIComponent(params.id)}`,
      response: row,
      cacheTtlMs: 60 * MINUTE,
    }),
  }
}

const demo = defineSource({
  name: 'demo',
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const slow = defineSource({
  name: 'slow',
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const tight = defineSource({
  name: 'tight',
  rateLimit: {
    rules: [{ hits: 1, periodS: 10, restrictS: 0 }],
    maxWaitMs: 2000,
  },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const other = defineSource({
  name: 'other',
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})

const sources = sourceSettings([demo, slow, tight])
type Source = keyof typeof sources

let agent: MockAgent
let http: HttpClient<Source>
let dispatched: { path: string; at: number }[]

function makeClient(cached = true): HttpClient<Source> {
  return createHttpClient<Source>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'silent', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources,
    dispatcher: agent,
    version: '9.9.9',
    ...(cached ? { cache: { store: createMemoryHttpCacheStore() } } : {}),
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  agent = new MockAgent()
  agent.disableNetConnect()
  dispatched = []
  http = makeClient()
})

afterEach(async () => {
  await agent.close()
  vi.useRealTimers()
})

function reply(
  path: string,
  status: number,
  body: unknown = GOOD,
  {
    headers = {},
    times = 1,
  }: { headers?: Record<string, string>; times?: number } = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method: 'GET' })
    .reply(
      status,
      () => {
        dispatched.push({ path, at: Date.now() })
        return typeof body === 'string' ? body : JSON.stringify(body)
      },
      { headers },
    )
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

function schemaError(error: unknown): SourceSchemaError {
  if (!(error instanceof SourceSchemaError)) {
    throw new Error(`expected a SourceSchemaError, got ${String(error)}`)
  }
  return error
}

function everyTextOf(error: Error): string {
  return JSON.stringify([
    error.message,
    error.stack,
    error.cause,
    Object.entries(error),
  ])
}

describe('fetchSource: valid responses', () => {
  test('a valid response returns typed data, fetchedAt and cache', async () => {
    reply('/list', 200)
    const result = await fetchSource(http, demo, 'list', {})
    expect(result).toEqual({
      data: [{ id: 'a', name: 'A' }],
      fetchedAt: new Date(0),
      cache: 'miss',
    })
    expect(Object.keys(result).sort()).toEqual(['cache', 'data', 'fetchedAt'])
  })

  test('a second call inside the TTL is a hit with no request', async () => {
    reply('/list', 200)
    const first = await fetchSource(http, demo, 'list', {})
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1)
    const second = await fetchSource(http, demo, 'list', {})
    expect(second).toEqual({ ...first, cache: 'hit' })
    expect(dispatched).toHaveLength(1)
  })

  test('an added field passes and is dropped', async () => {
    reply('/list', 200, [{ id: 'a', name: 'A', icon: 'a.png' }])
    const { data } = await fetchSource(http, demo, 'list', {})
    expect(data).toEqual([{ id: 'a', name: 'A' }])
  })

  test('an Age header moves fetchedAt back', async () => {
    vi.setSystemTime(100_000)
    reply('/list', 200, GOOD, { headers: { age: '30' } })
    const { fetchedAt } = await fetchSource(http, demo, 'list', {})
    expect(fetchedAt).toEqual(new Date(70_000))
  })

  test('an endpoint TTL of 1 h serves a hit at 30 min', async () => {
    reply('/item?id=a', 200, { id: 'a', name: 'A' })
    reply('/list', 200, GOOD, { times: 2 })
    await fetchSource(http, demo, 'item', { id: 'a' })
    await fetchSource(http, demo, 'list', {})
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    const item = await fetchSource(http, demo, 'item', { id: 'a' })
    const list = await fetchSource(http, demo, 'list', {})
    expect(item.cache).toBe('hit')
    expect(list.cache).toBe('miss')
    expect(dispatched.map(call => call.path)).toEqual([
      '/item?id=a',
      '/list',
      '/list',
    ])
  })

  test('a client without a cache store bypasses the cache', async () => {
    reply('/list', 200)
    const result = await fetchSource(makeClient(false), demo, 'list', {})
    expect(result).toMatchObject({ cache: 'bypass', data: GOOD })
  })

  test('two requests to a 1 / 2 s adapter are 2 s apart', async () => {
    reply('/list', 200)
    reply('/item?id=a', 200, { id: 'a', name: 'A' })
    const calls = [
      settle(fetchSource(http, slow, 'list', {})),
      settle(fetchSource(http, slow, 'item', { id: 'a' })),
    ]
    await vi.advanceTimersByTimeAsync(2000)
    for (const call of calls) expect((await call).ok).toBe(true)
    expect(dispatched).toEqual([
      { path: '/list', at: 0 },
      { path: '/item?id=a', at: 2000 },
    ])
  })
})

describe('fetchSource: schema drift', () => {
  test('a missing field throws SourceSchemaError naming [0].name', async () => {
    vi.setSystemTime(100_000)
    reply('/list', 200, [{ id: 'a' }], { headers: { age: '30' } })
    const error = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    expect(error).not.toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      code: 'POE2_SOURCE_SCHEMA',
      source: 'demo',
      endpoint: 'list',
      url: `${ORIGIN}/list`,
      fetchedAt: new Date(70_000),
      cache: 'miss',
      issueCount: 1,
    })
    expect(error.issues[0]?.path).toEqual([0, 'name'])
    expect(error.message).toContain('[0].name')
  })

  test('a retyped field throws SourceSchemaError', async () => {
    reply('/list', 200, [{ id: 7, name: 'A' }])
    const error = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    expect(error.issues.map(issue => issue.path)).toEqual([[0, 'id']])
  })

  test('an empty list is drift', async () => {
    reply('/list', 200, [])
    const error = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    expect(error.issues.map(issue => issue.path)).toEqual([[]])
  })

  test.each([
    ['an HTML body', 'tok-b7<html></html>'],
    ['an empty body', ''],
  ])(
    '%s with a 200 throws SourceSchemaError without quoting the body',
    async (_name, body) => {
      vi.setSystemTime(100_000)
      reply('/list', 200, body, { headers: { age: '30' } })
      const error = schemaError(
        await failure(fetchSource(http, demo, 'list', {})),
      )
      expect(error.issues).toEqual([
        { path: [], message: 'body is not valid JSON' },
      ])
      expect(error).toMatchObject({
        fetchedAt: new Date(70_000),
        cache: 'miss',
      })
      expect(error.cause).toBeUndefined()
      expect(everyTextOf(error)).not.toContain('tok-b7')

      await vi.advanceTimersByTimeAsync(1000)
      const cached = schemaError(
        await failure(fetchSource(http, demo, 'list', {})),
      )
      expect(cached).toMatchObject({
        fetchedAt: new Date(70_000),
        cache: 'hit',
      })
      expect(dispatched).toHaveLength(1)
    },
  )

  test('a bad 200 served from the cache fails the same way, with cache: hit', async () => {
    vi.setSystemTime(100_000)
    reply('/list', 200, [{ id: 'a' }])
    const first = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    await vi.advanceTimersByTimeAsync(1000)
    const second = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    expect([first.cache, second.cache]).toEqual(['miss', 'hit'])
    expect([first.fetchedAt, second.fetchedAt]).toEqual([
      new Date(100_000),
      new Date(100_000),
    ])
    expect(second.issues).toEqual(first.issues)
    expect(dispatched).toHaveLength(1)
  })

  test('query values never reach the error', async () => {
    reply('/item?id=tok-q-55ab', 200, { id: 'tok-q-55ab' })
    const error = schemaError(
      await failure(fetchSource(http, demo, 'item', { id: 'tok-q-55ab' })),
    )
    expect(error.url).toBe(`${ORIGIN}/item?id=[REDACTED]`)
    expect(everyTextOf(error)).not.toContain('tok-q-55ab')
  })

  test('2,000 bad rows give 20 issues, the full count and 3 paths in the message', async () => {
    reply(
      '/list',
      200,
      Array.from({ length: 2000 }, (_, index) => ({ id: String(index) })),
    )
    const error = schemaError(
      await failure(fetchSource(http, demo, 'list', {})),
    )
    expect(error.issueCount).toBe(2000)
    expect(error.issues).toHaveLength(20)
    expect(error.message).toContain('[2].name')
    expect(error.message).not.toContain('[3].name')
    expect(error.message).toContain('1997 more')
  })
})

describe('fetchSource: statuses and client errors', () => {
  test.each([
    [404, GOOD],
    [500, GOOD],
    [301, GOOD],
    [206, GOOD],
    [204, ''],
    [304, ''],
    [404, '<html>not found</html>'],
  ])(
    'any status other than 200 throws SourceResponseError before the body is validated (%i, body %j)',
    async (status, body) => {
      reply('/list', status, body)
      const error = await failure(fetchSource(http, demo, 'list', {}))
      expect(error).toBeInstanceOf(SourceResponseError)
      expect(error).not.toBeInstanceOf(SourceSchemaError)
      expect(error).toMatchObject({
        code: 'POE2_SOURCE_RESPONSE',
        source: 'demo',
        endpoint: 'list',
        url: `${ORIGIN}/list`,
        status,
      })
    },
  )

  test('client errors pass through unchanged', async () => {
    reply('/list', 401)
    const auth = await failure(fetchSource(http, demo, 'list', {}))
    expect(auth).toBeInstanceOf(HttpAuthError)
    expect(auth).toMatchObject({ code: 'POE2_HTTP_AUTH', status: 401 })

    reply('/item?id=a', 503, 'down', { times: 3 })
    const status = await failure(
      fetchSource(http, demo, 'item', { id: 'a' }),
      5000,
    )
    expect(status).toBeInstanceOf(HttpStatusError)
    expect(status).toMatchObject({
      code: 'POE2_HTTP_STATUS',
      status: 503,
      attempts: 3,
    })

    reply('/list', 200)
    await fetchSource(http, tight, 'list', {})
    const wait = await failure(fetchSource(http, tight, 'item', { id: 'a' }))
    expect(wait).toBeInstanceOf(RateLimitWaitError)
    expect(wait).toMatchObject({
      code: 'POE2_RATE_LIMIT_WAIT',
      source: 'tight',
      maxWaitMs: 2000,
    })
  })

  test('an adapter the client was not built with throws the client’s unknown-source error', async () => {
    const error = await failure(fetchSource(http as never, other, 'list', {}))
    expect(error).toBeInstanceOf(HttpRequestError)
    expect((error as Error).message).toBe('other: unknown HTTP source')
    expect(dispatched).toHaveLength(0)
  })
})

describe('fetchSource: caller mistakes', () => {
  test('params that fail their schema throw a ZodError before any request', async () => {
    reply('/item?id=1', 200, { id: '1', name: 'A' })
    const error = await failure(
      fetchSource(http, demo, 'item', { id: 1 } as never),
    )
    expect(error).toBeInstanceOf(z.ZodError)
    expect(dispatched).toHaveLength(0)
  })

  test.each(['nope', 'toString'])(
    'the endpoint name %s is unknown',
    async name => {
      const error = await failure(
        fetchSource(http, demo, name as never, {} as never),
      )
      expect(error).not.toBeInstanceOf(TypeError)
      expect((error as Error).message).toBe(`demo: unknown endpoint ${name}`)
      expect(dispatched).toHaveLength(0)
    },
  )
  test.each([
    'http://s.test/list?token=tok-1',
    '//s.test/list?token=tok-1',
    '/list?token=tok-1',
    'ftp://s.test/list?token=tok-1',
    'javascript:fetch("tok-1")',
  ])('the URL %s is refused before any request', async url => {
    const bad = defineSource({
      ...demo,
      endpoints: {
        list: defineEndpoint({
          params: z.object({}),
          url: () => url,
          response: z.array(row),
        }),
      },
    })
    const error = await failure(fetchSource(http, bad, 'list', {}))
    expect(error).not.toBeInstanceOf(HttpRequestError)
    expect((error as Error).message).toBe(
      'demo list: url() must return an absolute https URL',
    )
    expect(everyTextOf(error as Error)).not.toContain('tok-1')
    expect(dispatched).toHaveLength(0)
  })

  test('plain http is accepted for a server on this machine', async () => {
    const local = defineSource({
      ...demo,
      endpoints: {
        list: defineEndpoint({
          params: z.object({}),
          url: () => 'http://127.0.0.1:8080/list',
          response: z.array(row),
        }),
      },
    })
    agent
      .get('http://127.0.0.1:8080')
      .intercept({ path: '/list', method: 'GET' })
      .reply(200, JSON.stringify(GOOD))
    const result = await settle(fetchSource(http, local, 'list', {}))
    expect(result).toMatchObject({ ok: true, value: { data: GOOD } })
  })
})

describe('fetchSource: types', () => {
  const typeCases = async (bare: HttpClient) => {
    // @ts-expect-error demo has no endpoint named nope
    await fetchSource(http, demo, 'nope', {})
    // @ts-expect-error the item endpoint takes a string id
    await fetchSource(http, demo, 'item', { id: 1 })
    // @ts-expect-error this client was built without the demo source
    await fetchSource(bare, demo, 'list', {})
    const result = await fetchSource(http, demo, 'list', {})
    expectTypeOf(result.data[0]?.name).toEqualTypeOf<string | undefined>()
    expectTypeOf(result.fetchedAt).toEqualTypeOf<Date>()
  }

  test('wrong endpoint names, params and clients do not compile', () => {
    expectTypeOf(typeCases).toBeFunction()
  })
})

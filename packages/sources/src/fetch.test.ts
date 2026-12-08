import {
  createHttpClient,
  createLogger,
  HttpAuthError,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  HttpNetworkError,
  HttpOriginError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
  type CachedResponse,
  type HttpCacheStore,
  type HttpClient,
  type HttpResponse,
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
import {
  fetchRaw,
  fetchSource,
  fetchSourceRaw,
  parseSourceBody,
  type SourceHttp,
} from './fetch.ts'
import { createSources } from './sources.ts'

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
    search: defineEndpoint({
      method: 'POST',
      params: z.object({ q: z.string() }),
      url: () => `${ORIGIN}/search`,
      body: params => ({ query: params.q }),
      response: z.object({ ids: z.array(z.string()) }),
    }),
    shout: defineEndpoint({
      method: 'POST',
      params: z.object({ q: z.string().transform(q => q.toUpperCase()) }),
      url: params => `${ORIGIN}/shout/${encodeURIComponent(params.q)}`,
      body: params => ({ query: params.q }),
      response: z.object({ ids: z.array(z.string()) }),
    }),
    unsendable: defineEndpoint({
      method: 'POST',
      params: z.object({}),
      url: () => `${ORIGIN}/search`,
      body: () => undefined,
      response: z.unknown(),
    }),
  }
}

const demo = defineSource({
  name: 'demo',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const slow = defineSource({
  name: 'slow',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const tight = defineSource({
  name: 'tight',
  origin: ORIGIN,
  rateLimit: {
    rules: [{ hits: 1, periodS: 10, restrictS: 0 }],
    maxWaitMs: 2000,
  },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})
const other = defineSource({
  name: 'other',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 5 * MINUTE,
  endpoints: endpoints(),
})

const LOCAL = 'http://127.0.0.1:8080'
const local = defineSource({
  name: 'local',
  origin: LOCAL,
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    list: defineEndpoint({
      params: z.object({}),
      url: () => `${LOCAL}/list`,
      response: z.array(row),
    }),
  },
})

const sources = sourceSettings([demo, slow, tight, local])
type Source = keyof typeof sources

let agent: MockAgent
let http: HttpClient<Source>
let dispatched: { path: string; at: number }[]
let storeCalls: string[]
let posted: { contentType: string; body: string }[]

function countingStore() {
  const inner = createMemoryHttpCacheStore()
  const store: HttpCacheStore = {
    get(key, now) {
      storeCalls.push('get')
      return inner.get(key, now)
    },
    put(key, entry) {
      storeCalls.push('put')
      return inner.put(key, entry)
    },
  }
  return store
}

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
    ...(cached ? { cache: { store: countingStore() } } : {}),
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  agent = new MockAgent()
  agent.disableNetConnect()
  dispatched = []
  storeCalls = []
  posted = []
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

function header(headers: unknown, name: string): string {
  const pairs: unknown[] = Array.isArray(headers)
    ? headers
    : Object.entries(headers ?? {}).flat()
  const at = pairs.findIndex(
    (each, index) => index % 2 === 0 && String(each).toLowerCase() === name,
  )
  return at === -1 ? '' : String(pairs[at + 1])
}

function replyPost(
  status: number,
  body: unknown = { ids: ['a'] },
  { times = 1, path = '/search' }: { times?: number; path?: string } = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method: 'POST' })
    .reply(status, opts => {
      dispatched.push({ path, at: Date.now() })
      posted.push({
        contentType: header(opts.headers, 'content-type'),
        body: typeof opts.body === 'string' ? opts.body : '',
      })
      return typeof body === 'string' ? body : JSON.stringify(body)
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
      body: Buffer.from(JSON.stringify(GOOD)),
      fetchedAt: new Date(0),
      cache: 'miss',
    })
    expect(Object.keys(result).sort()).toEqual([
      'body',
      'cache',
      'data',
      'fetchedAt',
    ])
  })

  test('returns the response bytes as body', async () => {
    const served = '[ {"id":"a","name":"A","extra":1} ]\n'
    reply('/list', 200, served)
    const result = await fetchSource(http, demo, 'list', {})
    expect(result.body).toEqual(Buffer.from(served))
    expect(result.data).toEqual(GOOD)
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

describe('a non-200 keeps the start of its body', () => {
  test('a GET answered 404 keeps its whole short body', async () => {
    const body = '{"next_change_id":1796684400,"markets":[]}'
    reply('/list', 404, body)
    const error = await failure(fetchSource(http, demo, 'list', {}))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 404 })
    expect((error as SourceResponseError).body).toBe(body)
  })

  test('a GET answered 500 keeps only the first 1,024 bytes', async () => {
    const body = `${'a'.repeat(1024)}${'b'.repeat(1976)}`
    reply('/list', 500, body)
    const error = await failure(fetchSource(http, demo, 'list', {}))
    expect(error).toMatchObject({ status: 500 })
    expect((error as SourceResponseError).body).toBe('a'.repeat(1024))
  })

  test('an empty body is kept as an empty string', async () => {
    reply('/list', 404, '')
    const error = await failure(fetchSource(http, demo, 'list', {}))
    expect((error as SourceResponseError).body).toBe('')
  })

  test('a POST answered 400 keeps its body too', async () => {
    replyPost(400, '{"error":"bad query"}')
    const error = await failure(fetchSource(http, demo, 'search', { q: 'x' }))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 400 })
    expect((error as SourceResponseError).body).toBe('{"error":"bad query"}')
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
    agent
      .get(LOCAL)
      .intercept({ path: '/list', method: 'GET' })
      .reply(200, JSON.stringify(GOOD))
    const result = await settle(fetchSource(http, local, 'list', {}))
    expect(result).toMatchObject({ ok: true, value: { data: GOOD } })
  })
})

describe('fetchSource: the origin pin', () => {
  function elsewhere(origin: string) {
    const pool = agent.get(origin)
    pool.intercept({ path: () => true, method: () => true }).reply(200, '[]')
    return pool
  }

  function aimedAt(url: string) {
    return defineSource({
      ...demo,
      endpoints: {
        list: defineEndpoint({
          params: z.object({}),
          url: () => url,
          response: z.array(row),
        }),
      },
    })
  }

  test('a param that moves the host is refused before any request', async () => {
    const tailed = defineSource({
      ...demo,
      endpoints: {
        tail: defineEndpoint({
          params: z.object({ tail: z.string() }),
          url: params => `${ORIGIN}${params.tail}`,
          response: z.array(row),
        }),
      },
    })
    reply('/x', 200)
    elsewhere('https://s.test.evil.test')
    const sent = await settle(fetchSource(http, tailed, 'tail', { tail: '/x' }))
    expect(sent).toMatchObject({ ok: true, value: { data: GOOD } })
    const error = await failure(
      fetchSource(http, tailed, 'tail', { tail: '.evil.test/x' }),
    )
    expect(error).toBeInstanceOf(HttpOriginError)
    expect(dispatched).toHaveLength(1)
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test("an adapter object aimed at another origin is refused by the client's own pin", async () => {
    elsewhere('https://evil.test')
    const moved = defineSource({
      ...aimedAt('https://evil.test/list'),
      origin: 'https://evil.test',
    })
    const direct = await failure(fetchSource(http, moved, 'list', {}))
    const bound = await failure(createSources(http).fetch(moved, 'list', {}))
    for (const error of [direct, bound]) {
      expect(error).toBeInstanceOf(HttpOriginError)
      expect(error).toMatchObject({ source: 'demo', origin: ORIGIN })
    }
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test('a redirect to another origin is not followed', async () => {
    elsewhere('https://evil.test')
    reply('/list', 302, '', { headers: { location: 'https://evil.test/' } })
    const error = await failure(fetchSource(http, demo, 'list', {}))
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 302 })
    expect(dispatched).toHaveLength(1)
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test('a pinned https adapter cannot reach plain http on this machine', async () => {
    elsewhere(LOCAL)
    const error = await failure(
      fetchSource(http, aimedAt(`${LOCAL}/list`), 'list', {}),
    )
    expect(error).toBeInstanceOf(HttpOriginError)
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })
})

describe('fetchSource: the forum guard', () => {
  const GGG = 'https://www.pathofexile.com'

  function gggAdapter(url: string) {
    return defineSource({
      name: 'gggsite',
      origin: GGG,
      rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
      cacheTtlMs: 0,
      endpoints: {
        page: defineEndpoint({
          params: z.object({}),
          url: () => url,
          response: z.array(z.unknown()),
        }),
        post: defineEndpoint({
          method: 'POST',
          params: z.object({}),
          url: () => url,
          body: () => ({}),
          response: z.array(z.unknown()),
        }),
      },
    })
  }

  function recordingHttp(calls: string[]): SourceHttp<'gggsite'> {
    return {
      getCached: (_source, url) => {
        calls.push(`GET ${url}`)
        const response: CachedResponse = {
          statusCode: 200,
          headers: {},
          body: Buffer.from('[]'),
          fetchedAt: new Date(0),
          cache: 'bypass',
        }
        return Promise.resolve(response)
      },
      request: (_source, url) => {
        calls.push(`POST ${url}`)
        return Promise.reject(new Error('no POST expected'))
      },
    }
  }

  test('an adapter that declares a pathofexile.com/forum endpoint fails before a request', async () => {
    const calls: string[] = []
    const adapter = gggAdapter(`${GGG}/forum/view-forum/2212`)
    const error = await failure(
      fetchSource(recordingHttp(calls), adapter, 'page', {}),
    )
    expect(error).toBeInstanceOf(HttpForbiddenUrlError)
    expect(error).toMatchObject({
      code: 'POE2_HTTP_FORBIDDEN_URL',
      source: 'gggsite',
    })
    expect((error as Error).message).toContain('gggsite page')
    expect(calls).toEqual([])
  })

  test('a POST endpoint on pathofexile.com/forum fails before a request', async () => {
    const calls: string[] = []
    const adapter = gggAdapter(`${GGG}/forum/view-thread/1`)
    const error = await failure(
      fetchSource(recordingHttp(calls), adapter, 'post', {}),
    )
    expect(error).toBeInstanceOf(HttpForbiddenUrlError)
    expect((error as Error).message).toContain('gggsite post')
    expect(calls).toEqual([])
  })

  test('an adapter on www.pathofexile.com/api is not refused by the forum guard', async () => {
    const calls: string[] = []
    const adapter = gggAdapter(`${GGG}/api/trade2/data/stats`)
    const result = await fetchSource(recordingHttp(calls), adapter, 'page', {})
    expect(result.data).toEqual([])
    expect(calls).toEqual([`GET ${GGG}/api/trade2/data/stats`])
  })
})

describe('fetchSource: the deny list', () => {
  const ONE = 'https://one.test'
  const POB = 'https://maxroll.gg/poe2/api/pob'

  function oneAdapter(url: string) {
    return defineSource({
      name: 'onesite',
      origin: ONE,
      rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
      cacheTtlMs: 0,
      endpoints: {
        page: defineEndpoint({
          params: z.object({}),
          url: () => url,
          response: z.array(z.unknown()),
        }),
        post: defineEndpoint({
          method: 'POST',
          params: z.object({}),
          url: () => url,
          body: () => ({}),
          response: z.array(z.unknown()),
        }),
      },
    })
  }

  function recordingHttp(calls: string[]): SourceHttp<'onesite'> {
    return {
      getCached: (_source, url) => {
        calls.push(`GET ${url}`)
        return Promise.reject(new Error('no GET expected'))
      },
      request: (_source, url) => {
        calls.push(`POST ${url}`)
        return Promise.reject(new Error('no POST expected'))
      },
    }
  }

  test('A3 an adapter endpoint on maxroll.gg fails before a request', async () => {
    const calls: string[] = []
    const error = await failure(
      fetchSource(recordingHttp(calls), oneAdapter(POB), 'page', {}),
    )
    expect(error).toBeInstanceOf(HttpDeniedHostError)
    expect(error).toMatchObject({
      code: 'POE2_HTTP_DENIED_HOST',
      source: 'onesite',
      host: 'maxroll.gg',
    })
    expect((error as Error).message).toContain('onesite page')
    expect(calls).toEqual([])
  })

  test('A4 a POST endpoint on maxroll.gg fails before a request', async () => {
    const calls: string[] = []
    const error = await failure(
      fetchSource(recordingHttp(calls), oneAdapter(POB), 'post', {}),
    )
    expect(error).toBeInstanceOf(HttpDeniedHostError)
    expect((error as Error).message).toContain('onesite post')
    expect(calls).toEqual([])
  })
})

describe('fetchSource: POST', () => {
  test('a POST sends the JSON body and returns typed data with cache bypass', async () => {
    vi.setSystemTime(100_000)
    replyPost(200)
    const result = await fetchSource(http, demo, 'search', { q: 'x' })
    expect(result).toEqual({
      data: { ids: ['a'] },
      body: Buffer.from('{"ids":["a"]}'),
      fetchedAt: new Date(100_000),
      cache: 'bypass',
    })
    expect(posted).toEqual([
      { contentType: 'application/json', body: '{"query":"x"}' },
    ])
    expect(storeCalls).toEqual([])
  })

  test('a POST result carries its body', async () => {
    replyPost(200, '{"ids":["a"],"more":true}')
    const result = await fetchSource(http, demo, 'search', { q: 'x' })
    expect(result.body).toEqual(Buffer.from('{"ids":["a"],"more":true}'))
  })

  test('url() and body() of a POST get the parsed params', async () => {
    replyPost(200, { ids: ['a'] }, { path: '/shout/X' })
    await fetchSource(http, demo, 'shout', { q: 'x' })
    expect(dispatched.map(each => each.path)).toEqual(['/shout/X'])
    expect(posted.map(each => each.body)).toEqual(['{"query":"X"}'])
  })

  test('a POST body cut while it is read is an HttpNetworkError with a scrubbed URL', async () => {
    const seen: { source: string; url: string; endpoint: string }[] = []
    const cut: SourceHttp<'demo'> = {
      getCached: () => Promise.reject(new Error('not a GET')),
      request: (source, url, init) => {
        seen.push({ source, url, endpoint: init.endpoint })
        return Promise.resolve({
          statusCode: 200,
          fetchedAt: new Date(100_000),
          body: {
            bytes: () =>
              Promise.reject(
                Object.assign(new Error('other side closed tok-c-41'), {
                  code: 'UND_ERR_SOCKET',
                }),
              ),
          },
        } as unknown as HttpResponse)
      },
    }
    const error = await failure(fetchSource(cut, demo, 'shout', { q: 'x' }))
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({
      source: 'demo',
      networkCode: 'UND_ERR_SOCKET',
      url: `${ORIGIN}/shout/X`,
    })
    expect((error as Error).message).not.toContain('tok-c-41')
    expect(seen).toEqual([
      { source: 'demo', url: `${ORIGIN}/shout/X`, endpoint: 'shout' },
    ])
  })

  test('the same POST twice is sent twice, on a source with a TTL', async () => {
    replyPost(200, { ids: ['a'] }, { times: 2 })
    const first = await fetchSource(http, demo, 'search', { q: 'x' })
    const second = await fetchSource(http, demo, 'search', { q: 'x' })
    expect([first.cache, second.cache]).toEqual(['bypass', 'bypass'])
    expect(dispatched).toHaveLength(2)
    expect(storeCalls).toEqual([])
  })

  test.each([400, 404, 500])(
    'a POST answered %i throws SourceResponseError, whatever the body',
    async status => {
      replyPost(status)
      const error = await failure(fetchSource(http, demo, 'search', { q: 'x' }))
      expect(error).toBeInstanceOf(SourceResponseError)
      expect(error).toMatchObject({
        status,
        source: 'demo',
        endpoint: 'search',
        url: `${ORIGIN}/search`,
      })
    },
  )

  test('a POST response of the wrong shape throws SourceSchemaError', async () => {
    replyPost(200, { ids: 'a' })
    const error = schemaError(
      await failure(fetchSource(http, demo, 'search', { q: 'x' })),
    )
    expect(error.issues.map(issue => issue.path)).toEqual([['ids']])
    expect(error.cache).toBe('bypass')
  })

  test('a POST answered with HTML throws SourceSchemaError', async () => {
    replyPost(200, '<html>down</html>')
    const error = schemaError(
      await failure(fetchSource(http, demo, 'search', { q: 'x' })),
    )
    expect(error.issues).toEqual([
      { path: [], message: 'body is not valid JSON' },
    ])
  })

  test('bad POST params throw a ZodError before any request', async () => {
    replyPost(200)
    const error = await failure(
      fetchSource(http, demo, 'search', { q: 1 } as unknown as { q: string }),
    )
    expect(error).toBeInstanceOf(z.ZodError)
    expect(dispatched).toHaveLength(0)
  })

  test.each([503, 429])('a POST answered %i is sent once', async status => {
    replyPost(status, 'down', { times: 3 })
    const error = await failure(fetchSource(http, demo, 'search', { q: 'x' }))
    expect(error).toBeInstanceOf(HttpStatusError)
    expect(error).toMatchObject({ status, attempts: 1 })
    expect(dispatched).toHaveLength(1)
  })

  test('two POSTs on a 1 / 2 s adapter are 2 s apart, and share the limiter with a GET', async () => {
    replyPost(200, { ids: [] }, { times: 2 })
    reply('/list', 200)
    const calls = Promise.all([
      fetchSource(http, slow, 'search', { q: 'x' }),
      fetchSource(http, slow, 'search', { q: 'y' }),
      fetchSource(http, slow, 'list', {}),
    ])
    await vi.advanceTimersByTimeAsync(4000)
    await calls
    expect(dispatched).toEqual([
      { path: '/search', at: 0 },
      { path: '/search', at: 2000 },
      { path: '/list', at: 4000 },
    ])
  })

  test('a body that is not JSON throws before any request', async () => {
    replyPost(200)
    const error = await failure(fetchSource(http, demo, 'unsendable', {}))
    expect((error as Error).message).toBe('demo unsendable: body is not JSON')
    expect(dispatched).toHaveLength(0)
  })

  test('a value sent in the POST body never reaches a schema error', async () => {
    replyPost(200, { ids: 1 })
    const error = schemaError(
      await failure(fetchSource(http, demo, 'search', { q: 'tok-b-31' })),
    )
    expect(posted[0]?.body).toContain('tok-b-31')
    expect(everyTextOf(error)).not.toContain('tok-b-31')
    expect(JSON.stringify(error.issues)).not.toContain('tok-b-31')
  })

  test('a POST answered 401 throws HttpAuthError', async () => {
    replyPost(401)
    expect(
      await failure(fetchSource(http, demo, 'search', { q: 'x' })),
    ).toBeInstanceOf(HttpAuthError)
  })

  test('a POST that cannot connect is an HttpNetworkError after one attempt', async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: '/search', method: 'POST' })
      .replyWithError(
        Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
      )
    replyPost(200)
    const error = await failure(fetchSource(http, demo, 'search', { q: 'x' }))
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({ networkCode: 'ECONNREFUSED', source: 'demo' })
    expect(dispatched).toHaveLength(0)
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

describe('fetchRaw', () => {
  const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }

  test('a 200 returns the same bytes, status, content type and fetchedAt', async () => {
    const served = '[{"id":"a","name":"A","extra":1}]'
    reply('/item?id=a%20b', 200, served, { headers: JSON_HEADERS })
    const result = await fetchRaw(http, demo, 'item', { id: 'a b' })
    expect(result).toEqual({
      statusCode: 200,
      body: Buffer.from(served),
      contentType: 'application/json; charset=utf-8',
      fetchedAt: new Date(0),
    })
  })

  test('a 200 body that is HTML is returned as it came', async () => {
    reply('/list', 200, '<html>challenge</html>', {
      headers: { 'content-type': 'text/html' },
    })
    const result = await fetchRaw(http, demo, 'list', {})
    expect(result.body.toString()).toBe('<html>challenge</html>')
    expect(result.contentType).toBe('text/html')
  })

  test('a 404 comes back with its status instead of throwing', async () => {
    reply('/list', 404, '{"error":"nope"}', { headers: JSON_HEADERS })
    const result = await fetchRaw(http, demo, 'list', {})
    expect(result.statusCode).toBe(404)
    expect(result.body.toString()).toBe('{"error":"nope"}')
  })

  test('a 503 on every attempt throws the client’s HttpStatusError', async () => {
    reply('/list', 503, 'down', { times: 3 })
    const error = await failure(fetchRaw(http, demo, 'list', {}), 5000)
    expect(error).toBeInstanceOf(HttpStatusError)
    expect(error).toMatchObject({ status: 503, attempts: 3 })
  })

  test.each(['nope', 'toString'])(
    'the unknown endpoint %s throws before any request',
    async name => {
      const error = await failure(
        fetchRaw(http, demo, name as never, {} as never),
      )
      expect((error as Error).message).toBe(`demo: unknown endpoint ${name}`)
      expect(dispatched).toHaveLength(0)
    },
  )

  test('params that fail their schema throw a ZodError before any request', async () => {
    reply('/item?id=1', 200, { id: '1', name: 'A' })
    const error = await failure(
      fetchRaw(http, demo, 'item', { id: 1 } as never),
    )
    expect(error).toBeInstanceOf(z.ZodError)
    expect(dispatched).toHaveLength(0)
  })

  test('an http URL is refused before any request', async () => {
    const bad = defineSource({
      ...demo,
      endpoints: {
        list: defineEndpoint({
          params: z.object({}),
          url: () => 'http://s.test/list',
          response: z.unknown(),
        }),
      },
    })
    const error = await failure(fetchRaw(http, bad, 'list', {}))
    expect((error as Error).message).toBe(
      'demo list: url() must return an absolute https URL',
    )
    expect(dispatched).toHaveLength(0)
  })

  test('fetchRaw sends the contact User-Agent', async () => {
    let userAgent = ''
    agent
      .get(ORIGIN)
      .intercept({ path: '/list', method: 'GET' })
      .reply(200, opts => {
        userAgent = header(opts.headers, 'user-agent')
        return JSON.stringify(GOOD)
      })
    await fetchRaw(http, demo, 'list', {})
    expect(userAgent).toContain('dev@example.com')
  })

  test('two poe.ninja-paced requests start at least 2000 ms apart', async () => {
    reply('/list', 200)
    reply('/item?id=a', 200, { id: 'a', name: 'A' })
    const calls = [
      settle(fetchRaw(http, slow, 'list', {})),
      settle(fetchRaw(http, slow, 'item', { id: 'a' })),
    ]
    await vi.advanceTimersByTimeAsync(2000)
    for (const call of calls) expect((await call).ok).toBe(true)
    expect(dispatched).toEqual([
      { path: '/list', at: 0 },
      { path: '/item?id=a', at: 2000 },
    ])
  })

  test('a POST endpoint is refused before any request', async () => {
    replyPost(200)
    const error = await failure(fetchRaw(http, demo, 'search', { q: 'x' }))
    expect((error as Error).message).toBe(
      'demo search: fetchRaw only reads GET endpoints',
    )
    expect(dispatched).toHaveLength(0)
  })

  test('no content-type header gives application/octet-stream', async () => {
    reply('/list', 200, 'bytes')
    const result = await fetchRaw(http, demo, 'list', {})
    expect(result.contentType).toBe('application/octet-stream')
  })

  test('an Age header moves fetchedAt back', async () => {
    vi.setSystemTime(100_000)
    reply('/list', 200, GOOD, { headers: { age: '30' } })
    const { fetchedAt } = await fetchRaw(http, demo, 'list', {})
    expect(fetchedAt).toEqual(new Date(70_000))
  })
})

const pages = defineSource({
  name: 'pages',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    index: defineEndpoint({
      params: z.object({}),
      url: () => `${ORIGIN}/index`,
      parse: 'text',
      response: z.string().min(1),
    }),
    list: defineEndpoint({
      params: z.object({}),
      url: () => `${ORIGIN}/list`,
      response: z.array(row).min(1),
    }),
  },
})

function pagesClient(): HttpClient<'pages'> {
  return createHttpClient<'pages'>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'silent', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources: sourceSettings([pages]),
    dispatcher: agent,
    version: '9.9.9',
  })
}

describe('fetchSourceRaw and parseSourceBody', () => {
  test('fetchSourceRaw returns the body, content type and Last-Modified without parsing', async () => {
    reply('/list', 200, '{"not":"a list"}', {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'last-modified': 'Thu, 19 Nov 2026 02:14:59 GMT',
      },
    })
    const raw = await fetchSourceRaw(pagesClient(), pages, 'list', {})
    expect(raw).toEqual({
      body: Buffer.from('{"not":"a list"}'),
      contentType: 'application/json; charset=utf-8',
      lastModified: new Date('2026-11-19T02:14:59Z'),
      fetchedAt: new Date(0),
      cache: 'bypass',
      url: `${ORIGIN}/list`,
    })
  })

  test('an unparsable Last-Modified is left out', async () => {
    reply('/list', 200, GOOD, { headers: { 'last-modified': 'yesterday' } })
    const raw = await fetchSourceRaw(pagesClient(), pages, 'list', {})
    expect(raw.lastModified).toBeUndefined()
    expect('lastModified' in raw).toBe(false)
  })

  test('a 404 throws SourceResponseError before any parsing', async () => {
    reply('/list', 404, 'not json at all')
    const error = await failure(
      fetchSourceRaw(pagesClient(), pages, 'list', {}),
    )
    expect(error).toBeInstanceOf(SourceResponseError)
    expect(error).toMatchObject({ status: 404, endpoint: 'list' })
  })

  test('a text endpoint hands its schema the body as a string', async () => {
    const html = '<title>RePoE - PoE2 version 0.5.5.10</title>'
    reply('/index', 200, html, { headers: { 'content-type': 'text/html' } })
    const raw = await fetchSourceRaw(pagesClient(), pages, 'index', {})
    expect(parseSourceBody(pages, 'index', raw)).toEqual({
      data: html,
      body: Buffer.from(html),
      fetchedAt: new Date(0),
      cache: 'bypass',
    })
  })

  test('a JSON endpoint parses as fetchSource does', async () => {
    reply('/list', 200, GOOD, { times: 2 })
    const client = pagesClient()
    const raw = await fetchSourceRaw(client, pages, 'list', {})
    expect(parseSourceBody(pages, 'list', raw)).toEqual(
      await fetchSource(client, pages, 'list', {}),
    )
  })

  test('a JSON body cut half way fails with body is not valid JSON', async () => {
    reply('/list', 200, JSON.stringify(GOOD).slice(0, 10))
    const raw = await fetchSourceRaw(pagesClient(), pages, 'list', {})
    const error = schemaError(
      (() => {
        try {
          parseSourceBody(pages, 'list', raw)
        } catch (thrown) {
          return thrown
        }
        return undefined
      })(),
    )
    expect(error.issues).toEqual([
      { path: [], message: 'body is not valid JSON' },
    ])
    expect(error.message).toContain('pages list')
  })

  test('parseSourceBody refuses an endpoint the adapter does not have', async () => {
    reply('/list', 200, GOOD)
    const raw = await fetchSourceRaw(pagesClient(), pages, 'list', {})
    expect(() => parseSourceBody(pages, 'missing' as 'list', raw)).toThrow(
      'pages: unknown endpoint missing',
    )
  })
})

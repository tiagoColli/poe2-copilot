import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { withLogContext } from '../log-context.ts'
import { createLogger } from '../logger.ts'
import { capture, type Capture } from '../test-capture.ts'
import type {
  HttpCacheEntry,
  HttpCacheKey,
  HttpCacheStore,
} from './cache-store.ts'
import {
  createHttpClient,
  type CachedResponse,
  type HttpCacheOptions,
  type HttpClient,
} from './client.ts'
import type { Clock } from './context.ts'
import {
  HttpAuthError,
  HttpNetworkError,
  HttpOriginError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from './errors.ts'
import type { SourceSettings } from './sources.ts'
import { createMemoryHttpCacheStore } from './memory-cache-store.ts'

const ORIGIN = 'https://h.test'
const TTL = 300_000
const HOUR = 3_600_000
const RULES = [{ hits: 100, periodS: 1, restrictS: 0 }]

const sources = {
  fast: { rules: RULES, cacheTtlMs: TTL },
  a: { rules: RULES, cacheTtlMs: TTL },
  b: { rules: RULES, cacheTtlMs: TTL },
  leagues: {
    rules: RULES,
    cacheTtlMs: TTL,
    endpointCacheTtlMs: { leagues: HOUR },
  },
  nottl: { rules: RULES },
  pinned: { rules: RULES, cacheTtlMs: TTL, origin: 'https://s.test' },
} satisfies Record<string, SourceSettings>

type Source = keyof typeof sources

type StoreCall = { op: 'get' | 'put'; key: HttpCacheKey }

type SpyStore = HttpCacheStore & {
  calls: StoreCall[]
  inner: ReturnType<typeof createMemoryHttpCacheStore>
  onGet: (() => Promise<HttpCacheEntry | undefined>) | undefined
  onPut: (() => Promise<void>) | undefined
}

function spyStore(): SpyStore {
  const inner = createMemoryHttpCacheStore()
  const spy: SpyStore = {
    calls: [],
    inner,
    onGet: undefined,
    onPut: undefined,
    get(key, now) {
      spy.calls.push({ op: 'get', key })
      return spy.onGet ? spy.onGet() : inner.get(key, now)
    },
    put(key, entry) {
      spy.calls.push({ op: 'put', key })
      return spy.onPut ? spy.onPut() : inner.put(key, entry)
    },
  }
  return spy
}

type Seen = {
  path: string
  at: number
  inm: string[]
  ims: string[]
  sent: (name: string) => string[]
}

let agent: MockAgent
let out: Capture
let store: SpyStore
let client: HttpClient<Source>
let seen: Seen[]

function makeClient(
  cache: Partial<HttpCacheOptions> | null = {},
  clock?: Clock,
): HttpClient<Source> {
  return createHttpClient<Source>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'trace', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources,
    dispatcher: agent,
    version: '9.9.9',
    ...(clock === undefined ? {} : { clock }),
    ...(cache === null ? {} : { cache: { store, ...cache } }),
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  agent = new MockAgent()
  agent.disableNetConnect()
  out = capture()
  seen = []
  store = spyStore()
  client = makeClient()
})

afterEach(async () => {
  try {
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    await agent.close()
    vi.useRealTimers()
  }
})

function headerValues(headers: unknown, name: string): string[] {
  const pairs: [string, unknown][] = []
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) {
      pairs.push([String(headers[i]), headers[i + 1]])
    }
  } else if (headers !== null && typeof headers === 'object') {
    pairs.push(...Object.entries(headers))
  }
  return pairs
    .filter(([key]) => key.toLowerCase() === name)
    .map(([, value]) => String(value))
}

function reply(
  path: string,
  status: number,
  {
    headers = {},
    body = `body ${String(status)}`,
    times = 1,
  }: {
    headers?: Record<string, string | string[]>
    body?: string
    times?: number
  } = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method: 'GET' })
    .reply(
      status,
      opts => {
        seen.push({
          path: opts.path,
          at: Date.now(),
          inm: headerValues(opts.headers, 'if-none-match'),
          ims: headerValues(opts.headers, 'if-modified-since'),
          sent: name => headerValues(opts.headers, name),
        })
        return status === 304 ? '' : body
      },
      { headers },
    )
    .times(times)
}

async function settle<T>(promise: Promise<T>, ms = 0) {
  const state = { done: false }
  const result = promise.then(
    value => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  void result.then(() => {
    state.done = true
  })
  await vi.advanceTimersByTimeAsync(ms)
  if (!state.done) {
    throw new Error(`the call did not settle after ${String(ms)} fake ms`)
  }
  return result
}

async function ok(promise: Promise<CachedResponse>, ms = 0) {
  const result = await settle(promise, ms)
  if (!result.ok) throw result.error
  return result.value
}

async function failure(promise: Promise<unknown>, ms = 0): Promise<unknown> {
  const result = await settle(promise, ms)
  if (result.ok) throw new Error('expected the call to fail')
  return result.error
}

function at(ms: number) {
  vi.setSystemTime(ms)
}

function cacheLines() {
  return out.lines().filter(line => line.msg === 'http cache')
}

function storeErrors() {
  return out.lines().filter(line => line.msg === 'http cache store error')
}

function key(path: string, source: Source = 'fast'): HttpCacheKey {
  return { source, method: 'GET', url: `${ORIGIN}${path}` }
}

function stored(path: string, source: Source = 'fast') {
  return store.inner.get(key(path, source), new Date(Date.now()))
}

function puts() {
  return store.calls.filter(call => call.op === 'put')
}

const U = `${ORIGIN}/a`

describe('miss, hit and revalidation', () => {
  test('a miss carries fetchedAt = receive time', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' }, body: 'v1' })
    const result = await ok(client.getCached('fast', U))
    expect(result).toMatchObject({ statusCode: 200, cache: 'miss' })
    expect(result.body.toString()).toBe('v1')
    expect(Buffer.isBuffer(result.body)).toBe(true)
    expect(result.fetchedAt).toEqual(new Date(0))
    expect(seen).toHaveLength(1)
    expect((await stored('/a'))?.staleAt).toEqual(new Date(TTL))
  })

  test('a hit carries the original fetchedAt, status and headers', async () => {
    reply('/a', 200, {
      headers: { etag: '"v1"', 'content-type': 'text/plain' },
      body: 'v1',
    })
    const miss = await ok(client.getCached('fast', U))
    at(TTL - 1)
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('hit')
    expect(result.statusCode).toBe(200)
    expect(result.headers).toStrictEqual(miss.headers)
    expect(result.body.toString()).toBe('v1')
    expect(result.fetchedAt).toEqual(new Date(0))
    expect(seen).toHaveLength(1)
    expect(cacheLines()).toEqual([
      expect.objectContaining({
        level: 30,
        source: 'fast',
        endpoint: 'default',
        url: U,
        cache: 'hit',
        ageMs: TTL - 1,
      }),
    ])
  })

  test('a hit does not replay set-cookie or a stale age', async () => {
    reply('/a', 200, {
      headers: {
        etag: '"v1"',
        'content-type': 'text/plain',
        'set-cookie': '__cf_bm=abc; path=/',
        age: '3',
      },
    })
    await ok(client.getCached('fast', U))
    at(60_000)
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('hit')
    expect(result.headers).toStrictEqual({
      etag: '"v1"',
      'content-type': 'text/plain',
    })
  })

  test('a stale row with an ETag sends If-None-Match and a 304 serves the stored response', async () => {
    reply('/a', 200, {
      headers: { etag: '"v1"', 'content-type': 'text/plain' },
      body: 'v1',
    })
    const miss = await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 304, { headers: { 'x-from-304': '1' } })
    const result = await ok(client.getCached('fast', U))
    expect(seen[1]?.inm).toEqual(['"v1"'])
    expect(result).toMatchObject({ statusCode: 200, cache: 'revalidated' })
    expect(result.headers).toStrictEqual(miss.headers)
    expect(result.body.toString()).toBe('v1')
    expect(result.fetchedAt).toEqual(new Date(TTL))
    const entry = await stored('/a')
    expect(entry?.staleAt).toEqual(new Date(2 * TTL))
    expect(entry?.deleteAt).toEqual(new Date(2 * TTL + HOUR))
    expect(cacheLines()[0]).toMatchObject({ cache: 'revalidated', ageMs: 0 })
  })

  test('a 304 with age 558 sets fetchedAt to now − 558 s', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 304, { headers: { age: '558' } })
    const result = await ok(client.getCached('fast', U))
    expect(result.fetchedAt).toEqual(new Date(TTL - 558_000))
    expect((await stored('/a'))?.staleAt).toEqual(new Date(2 * TTL))
  })

  test('a 304 received after staleAt counts the next TTL from receipt', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', U))
    at(TTL + 10_000)
    reply('/a', 304)
    await ok(client.getCached('fast', U))
    const entry = await stored('/a')
    expect(entry?.staleAt).toEqual(new Date(TTL + 10_000 + TTL))
    expect(entry?.deleteAt).toEqual(new Date(TTL + 10_000 + TTL + HOUR))
  })

  test('after a 304 the row is fresh for another full TTL: no request until the second expiry', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' }, body: 'v1' })
    await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 304)
    await ok(client.getCached('fast', U))
    at(2 * TTL - 1)
    expect((await ok(client.getCached('fast', U))).cache).toBe('hit')
    expect(seen).toHaveLength(2)
    at(2 * TTL)
    reply('/a', 304)
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('revalidated')
    expect(result.body.toString()).toBe('v1')
    expect(seen.map(s => [s.at, s.inm])).toEqual([
      [0, []],
      [TTL, ['"v1"']],
      [2 * TTL, ['"v1"']],
    ])
  })

  test('Last-Modified only sends If-Modified-Since', async () => {
    const lastModified = 'Thu, 01 Jan 2026 00:00:00 GMT'
    reply('/a', 200, { headers: { 'last-modified': lastModified } })
    await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 304)
    expect((await ok(client.getCached('fast', U))).cache).toBe('revalidated')
    expect(seen[1]).toMatchObject({ inm: [], ims: [lastModified] })
  })

  test('a stale row without validators is refetched without conditional headers', async () => {
    reply('/a', 200, { body: 'one' })
    await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 200, { body: 'two' })
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('miss')
    expect(result.body.toString()).toBe('two')
    expect(seen[1]).toMatchObject({ inm: [], ims: [] })
    const entry = await stored('/a')
    expect(entry?.body.toString()).toBe('two')
    expect(entry?.fetchedAt).toEqual(new Date(TTL))
  })

  test('a 200 to a conditional request replaces the entry', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' }, body: 'v1' })
    await ok(client.getCached('fast', U))
    at(TTL)
    reply('/a', 200, { headers: { etag: '"v2"' }, body: 'v2' })
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('miss')
    expect(result.body.toString()).toBe('v2')
    const entry = await stored('/a')
    expect(entry?.etag).toBe('"v2"')
    expect(entry?.body.toString()).toBe('v2')
  })

  test('Age 7189 moves fetchedAt back 7189 s and the row stays fresh for a full TTL', async () => {
    reply('/a', 200, { headers: { age: '7189', etag: '"v1"' } })
    const first = await ok(client.getCached('fast', U))
    expect(first.fetchedAt).toEqual(new Date(-7_189_000))
    at(TTL - 1)
    const second = await ok(client.getCached('fast', U))
    expect(second.cache).toBe('hit')
    expect(second.fetchedAt).toEqual(new Date(-7_189_000))
  })

  test('a miss returns the fetchedAt it stores, even when the clock moves', async () => {
    let ticks = 0
    client = makeClient(
      {},
      {
        now: () => Date.now() + ticks++,
        sleep: ms =>
          new Promise(resolve => {
            setTimeout(resolve, ms)
          }),
      },
    )
    reply('/a', 200, { headers: { etag: '"v1"' } })
    const result = await ok(client.getCached('fast', U))
    expect(result.fetchedAt).toEqual((await stored('/a'))?.fetchedAt)
  })
})

describe('what is not stored', () => {
  test('no-store is served and never stored', async () => {
    reply('/a', 200, { headers: { 'cache-control': 'no-store' }, times: 2 })
    expect((await ok(client.getCached('fast', U))).cache).toBe('miss')
    await ok(client.getCached('fast', U))
    expect(puts()).toEqual([])
    expect(seen).toHaveLength(2)
  })

  test('private is served and never stored', async () => {
    reply('/a', 200, {
      headers: { 'cache-control': 'private, max-age=60', etag: '"v1"' },
      times: 2,
    })
    await ok(client.getCached('fast', U))
    await ok(client.getCached('fast', U))
    expect(puts()).toEqual([])
    expect(seen).toHaveLength(2)
  })

  test('404 and 500 are returned and not stored', async () => {
    reply('/a', 404)
    reply('/b', 500)
    const notFound = await ok(client.getCached('fast', U))
    expect(notFound).toMatchObject({ statusCode: 404, cache: 'miss' })
    expect(notFound.body.toString()).toBe('body 404')
    expect((await ok(client.getCached('fast', `${ORIGIN}/b`))).statusCode).toBe(
      500,
    )
    expect(puts()).toEqual([])
  })

  test('429 ×3 throws HttpStatusError and 401 throws HttpAuthError, nothing stored', async () => {
    reply('/a', 429, { headers: { 'retry-after': '1' }, times: 3 })
    reply('/b', 401)
    const status = await failure(client.getCached('fast', U), 3000)
    expect(seen.map(s => s.at)).toEqual([0, 1000, 2000])
    expect(status).toBeInstanceOf(HttpStatusError)
    const auth = await failure(client.getCached('fast', `${ORIGIN}/b`))
    expect(auth).toBeInstanceOf(HttpAuthError)
    expect(puts()).toEqual([])
  })

  test('a network failure is an HttpNetworkError and leaves nothing cached', async () => {
    agent
      .get(ORIGIN)
      .intercept({ path: '/a', method: 'GET' })
      .replyWithError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))
      .times(3)
    reply('/a', 200)
    const error = await failure(client.getCached('fast', U), 1500)
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({ networkCode: 'ECONNRESET', source: 'fast' })
    expect(puts()).toEqual([])
    expect((await ok(client.getCached('fast', U))).cache).toBe('miss')
  })

  test('a body larger than maxEntryBytes is served and not stored', async () => {
    client = makeClient({ maxEntryBytes: 10 })
    reply('/a', 200, { body: 'x'.repeat(11) })
    const result = await ok(client.getCached('fast', U))
    expect(result.body.toString()).toBe('x'.repeat(11))
    expect(puts()).toEqual([])
  })
})

describe('a 200 over the entry cap', () => {
  function oversizeLines() {
    return out
      .lines()
      .filter(
        line => line.msg === 'http cache entry over the size cap, not stored',
      )
  }

  test('a 200 over maxEntryBytes is returned, not stored, and logged once at warn', async () => {
    client = makeClient({ maxEntryBytes: 100 })
    reply('/a', 200, { body: 'x'.repeat(101) })
    const result = await ok(client.getCached('fast', U, { endpoint: 'list' }))
    expect(result).toMatchObject({ statusCode: 200, cache: 'miss' })
    expect(result.body.byteLength).toBe(101)
    expect(puts()).toEqual([])
    expect(await stored('/a')).toBeUndefined()
    expect(oversizeLines()).toEqual([
      expect.objectContaining({
        level: 40,
        source: 'fast',
        endpoint: 'list',
        url: U,
        cache: 'miss',
        bytes: 101,
        maxEntryBytes: 100,
      }),
    ])
  })

  test('a 200 of exactly maxEntryBytes is stored with no warning', async () => {
    client = makeClient({ maxEntryBytes: 100 })
    reply('/a', 200, { body: 'x'.repeat(100) })
    await ok(client.getCached('fast', U))
    expect(puts()).toHaveLength(1)
    expect(oversizeLines()).toEqual([])
  })

  test('a 404 over the cap is not stored and not logged as oversize', async () => {
    client = makeClient({ maxEntryBytes: 100 })
    reply('/a', 404, { body: 'x'.repeat(101) })
    await ok(client.getCached('fast', U))
    expect(puts()).toEqual([])
    expect(oversizeLines()).toEqual([])
  })

  test('a small no-store 200 is not stored and not logged as oversize', async () => {
    client = makeClient({ maxEntryBytes: 100 })
    reply('/a', 200, { headers: { 'cache-control': 'no-store' } })
    await ok(client.getCached('fast', U))
    expect(puts()).toEqual([])
    expect(oversizeLines()).toEqual([])
  })
})

describe('TTL settings and bypass', () => {
  test('a source without a TTL bypasses the store', async () => {
    reply('/a', 200)
    const result = await ok(client.getCached('nottl', U))
    expect(result.cache).toBe('bypass')
    expect(store.calls).toEqual([])
  })

  test('an endpoint TTL of 1 h serves a hit at 30 min where the source TTL is 5 min', async () => {
    reply('/l', 200, { headers: { etag: '"v1"' } })
    const url = `${ORIGIN}/l`
    await ok(client.getCached('leagues', url, { endpoint: 'leagues' }))
    at(1_800_000)
    const result = await ok(
      client.getCached('leagues', url, { endpoint: 'leagues' }),
    )
    expect(result.cache).toBe('hit')
    expect(seen).toHaveLength(1)
  })

  test.each<[string, string]>([
    ['authorization', 'Bearer x'],
    ['cookie', 'POESESSID=x'],
    ['x-api-key', 'k-1'],
  ])(
    'a request with %s bypasses the store and still sends it',
    async (name, value) => {
      reply('/a', 200, { times: 2 })
      const headers = { [name]: value }
      expect((await ok(client.getCached('fast', U, { headers }))).cache).toBe(
        'bypass',
      )
      expect((await ok(client.getCached('fast', U, { headers }))).cache).toBe(
        'bypass',
      )
      expect(store.calls).toEqual([])
      expect(seen.map(s => s.sent(name))).toEqual([[value], [value]])
    },
  )

  test('a bypassed call passes endpoint and signal to request', async () => {
    reply('/a', 200)
    await ok(client.getCached('nottl', U, { endpoint: 'items' }))
    expect(out.lines().find(line => line.msg === 'http request')).toMatchObject(
      { endpoint: 'items' },
    )
    reply('/b', 200)
    const aborted = await failure(
      client.getCached('nottl', `${ORIGIN}/b`, { signal: AbortSignal.abort() }),
    )
    expect(aborted).toMatchObject({ name: 'AbortError' })
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test('with no cache option every call is bypass, buffered, with fetchedAt', async () => {
    client = makeClient(null)
    reply('/a', 200, {
      headers: { etag: '"v1"', age: '5' },
      body: 'v1',
      times: 2,
    })
    const first = await ok(client.getCached('fast', U))
    const second = await ok(client.getCached('fast', U))
    expect(first).toMatchObject({ cache: 'bypass', statusCode: 200 })
    expect(Buffer.isBuffer(first.body)).toBe(true)
    expect(first.body.toString()).toBe('v1')
    expect(first.fetchedAt).toEqual(new Date(-5000))
    expect(second.cache).toBe('bypass')
    expect(seen).toHaveLength(2)
    expect(store.calls).toEqual([])
  })

  test("a caller's own If-None-Match bypasses and gets the 304", async () => {
    reply('/a', 304)
    const result = await ok(
      client.getCached('fast', U, { headers: { 'if-none-match': '"x"' } }),
    )
    expect(result).toMatchObject({ cache: 'bypass', statusCode: 304 })
    expect(store.calls).toEqual([])
  })

  test('a URL longer than 2 kB bypasses the store', async () => {
    const path = `/a?q=${'x'.repeat(2048)}`
    reply(path, 200, { times: 2 })
    expect((await ok(client.getCached('fast', `${ORIGIN}${path}`))).cache).toBe(
      'bypass',
    )
    expect(store.calls).toEqual([])
  })

  test('a URL of exactly 2048 bytes is cached', async () => {
    const path = `/a?q=${'x'.repeat(2048 - ORIGIN.length - 5)}`
    expect(`${ORIGIN}${path}`).toHaveLength(2048)
    reply(path, 200)
    expect((await ok(client.getCached('fast', `${ORIGIN}${path}`))).cache).toBe(
      'miss',
    )
  })
})

describe('cache options', () => {
  test('storeTimeoutMs sets how long a get may take', async () => {
    client = makeClient({ storeTimeoutMs: 50 })
    store.onGet = () => new Promise(() => {})
    reply('/a', 200)
    const result = await ok(client.getCached('fast', U), 50)
    expect(result.cache).toBe('miss')
    expect(seen.map(s => s.at)).toEqual([50])
  })

  test('revalidateWindowMs sets how long a stale row with a validator is kept', async () => {
    client = makeClient({ revalidateWindowMs: 60_000 })
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', U))
    expect((await stored('/a'))?.deleteAt).toEqual(new Date(TTL + 60_000))
  })

  test.each<[string, Partial<HttpCacheOptions>]>([
    ['storeTimeoutMs 0', { storeTimeoutMs: 0 }],
    ['storeTimeoutMs NaN', { storeTimeoutMs: Number.NaN }],
    ['maxEntryBytes -1', { maxEntryBytes: -1 }],
    ['maxEntryBytes 1.5', { maxEntryBytes: 1.5 }],
    ['revalidateWindowMs -1', { revalidateWindowMs: -1 }],
    [
      'revalidateWindowMs Infinity',
      { revalidateWindowMs: Number.POSITIVE_INFINITY },
    ],
  ])('%s is rejected', (_name, options) => {
    expect(() => makeClient(options)).toThrow(/^http cache: /)
  })

  test('maxEntryBytes 0 and revalidateWindowMs 0 are allowed', () => {
    expect(() =>
      makeClient({ maxEntryBytes: 0, revalidateWindowMs: 0 }),
    ).not.toThrow()
  })
})

describe('store failures', () => {
  test('a failed get counts as a miss', async () => {
    store.onGet = () => Promise.reject(new Error('connection refused'))
    reply('/a', 200)
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('miss')
    expect(seen).toHaveLength(1)
    expect(storeErrors()).toEqual([
      expect.objectContaining({
        level: 40,
        op: 'get',
        source: 'fast',
        url: U,
        errorName: 'Error',
      }),
    ])
  })

  test('the error code of a wrapped driver error is logged', async () => {
    store.onGet = () =>
      Promise.reject(
        new Error('Failed query', {
          cause: Object.assign(new Error('terminating'), { code: '57P01' }),
        }),
      )
    reply('/a', 200)
    await ok(client.getCached('fast', U))
    expect(storeErrors()).toEqual([
      expect.objectContaining({ errorName: 'Error', errorCode: '57P01' }),
    ])
  })

  test('a get that never settles times out after 1 s', async () => {
    store.onGet = () => new Promise(() => {})
    reply('/a', 200)
    const result = await ok(client.getCached('fast', U), 1000)
    expect(result.cache).toBe('miss')
    expect(seen.map(s => s.at)).toEqual([1000])
    expect(storeErrors()).toEqual([
      expect.objectContaining({ op: 'get', errorName: 'TimeoutError' }),
    ])
  })

  test('a put that never settles times out after 1 s and the response is returned', async () => {
    store.onPut = () => new Promise(() => {})
    reply('/a', 200, { body: 'v1' })
    const result = await ok(client.getCached('fast', U), 1000)
    expect(result).toMatchObject({ cache: 'miss', statusCode: 200 })
    expect(result.body.toString()).toBe('v1')
    expect(storeErrors()).toEqual([
      expect.objectContaining({ op: 'put', errorName: 'TimeoutError' }),
    ])
  })

  test('a failed put after a 200 still returns the response', async () => {
    store.onPut = () => Promise.reject(new Error('disk full'))
    reply('/a', 200, { body: 'v1' })
    const result = await ok(client.getCached('fast', U))
    expect(result).toMatchObject({ cache: 'miss', statusCode: 200 })
    expect(result.body.toString()).toBe('v1')
    expect(storeErrors()).toEqual([expect.objectContaining({ op: 'put' })])
  })

  test('a failed put after a 304 still serves the stored body', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' }, body: 'v1' })
    await ok(client.getCached('fast', U))
    store.onPut = () => Promise.reject(new Error('disk full'))
    at(TTL)
    reply('/a', 304)
    const result = await ok(client.getCached('fast', U))
    expect(result.cache).toBe('revalidated')
    expect(result.body.toString()).toBe('v1')
    expect(storeErrors()).toEqual([expect.objectContaining({ op: 'put' })])
  })

  test('a get that rejects after its timeout logs once and leaves nothing behind', async () => {
    store.onGet = () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('late'))
        }, 3000)
      })
    reply('/a', 200)
    const result = await ok(client.getCached('fast', U), 3000)
    expect(result.cache).toBe('miss')
    expect(seen.map(s => s.at)).toEqual([1000])
    expect(storeErrors()).toHaveLength(1)
    expect(storeErrors()[0]).toMatchObject({ errorName: 'TimeoutError' })
  })
})

describe('keys, context and secrets', () => {
  test('the http cache line carries requestId from withLogContext', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', U))
    await ok(
      withLogContext({ requestId: 'r1' }, () => client.getCached('fast', U)),
    )
    expect(cacheLines()).toEqual([
      expect.objectContaining({ cache: 'hit', requestId: 'r1' }),
    ])
  })

  test('the same URL under two sources is fetched and stored twice', async () => {
    reply('/a', 200, { times: 2 })
    await ok(client.getCached('a', U))
    await ok(client.getCached('b', U))
    expect((await ok(client.getCached('a', U))).cache).toBe('hit')
    expect(seen).toHaveLength(2)
    expect(store.inner.size()).toBe(2)
  })

  test('three concurrent misses for one URL make three requests and leave one entry', async () => {
    reply('/a', 200, { times: 3 })
    const results = await Promise.all([
      ok(client.getCached('fast', U)),
      ok(client.getCached('fast', U)),
      ok(client.getCached('fast', U)),
    ])
    expect(results.map(r => r.cache)).toEqual(['miss', 'miss', 'miss'])
    expect(seen).toHaveLength(3)
    expect(store.inner.size()).toBe(1)
  })

  test('a query token never reaches the logs', async () => {
    const secretUrl = `${ORIGIN}/a?token=tok-q-55ab`
    reply('/a?token=tok-q-55ab', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', secretUrl))
    await ok(client.getCached('fast', secretUrl))
    store.onGet = () =>
      Promise.reject(
        Object.assign(new Error(`duplicate key ${secretUrl}`), {
          code: '23505',
          detail: `Key (url)=(${secretUrl}) already exists.`,
        }),
      )
    reply('/a?token=tok-q-55ab', 200)
    await ok(client.getCached('fast', secretUrl))
    expect(cacheLines()).toHaveLength(1)
    expect(storeErrors()).toEqual([
      expect.objectContaining({
        errorName: 'Error',
        errorCode: '23505',
        url: `${ORIGIN}/a?token=[REDACTED]`,
      }),
    ])
    expect(out.text()).not.toContain('tok-q-55ab')
  })

  test('the fragment is not part of the key', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', `${U}#one`))
    expect((await ok(client.getCached('fast', `${U}#two`))).cache).toBe('hit')
    expect(seen).toHaveLength(1)
    expect(store.calls.map(c => c.key.url)).toEqual([U, U, U])
  })

  test('userinfo is not part of the key', async () => {
    reply('/a', 200, { headers: { etag: '"v1"' } })
    await ok(client.getCached('fast', 'https://user:pw-9x@h.test/a'))
    expect(store.calls.map(c => c.key.url)).toEqual([U, U])
  })

  test('endpoint, maxWaitMs and signal reach request', async () => {
    reply('/a', 429, { headers: { 'retry-after': '5' } })
    const error = await failure(
      client.getCached('fast', U, { endpoint: 'items', maxWaitMs: 2000 }),
    )
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ neededMs: 5000, maxWaitMs: 2000 })
    expect(out.lines().find(line => line.msg === 'http request')).toMatchObject(
      { endpoint: 'items' },
    )
    at(10_000)
    reply('/b', 200)
    const aborted = await failure(
      client.getCached('fast', `${ORIGIN}/b`, { signal: AbortSignal.abort() }),
    )
    expect(aborted).toMatchObject({ name: 'AbortError' })
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test('an unknown source throws HttpRequestError with no store call', async () => {
    const error = await failure(client.getCached('nope' as Source, U))
    expect(error).toBeInstanceOf(HttpRequestError)
    expect((error as Error).message).toBe('nope: unknown HTTP source')
    expect(store.calls).toEqual([])
  })

  test('getCached refuses another origin with no store call', async () => {
    reply('/list', 200)
    const error: unknown = await client
      .getCached('pinned', `${ORIGIN}/list`)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HttpOriginError)
    expect(store.calls).toEqual([])
    expect(seen).toEqual([])
    await client.getCached('fast', `${ORIGIN}/list`)
    expect(seen).toHaveLength(1)
  })

  test('an invalid URL throws HttpRequestError without the token', async () => {
    const error = await failure(
      client.getCached('fast', 'not a url ?token=tok-q-55ab'),
    )
    expect(error).toBeInstanceOf(HttpRequestError)
    expect(error).toMatchObject({ code: 'POE2_HTTP_REQUEST', source: 'fast' })
    const err = error as Error
    expect(err.message).toBe('fast: invalid URL')
    expect(err).not.toHaveProperty('input')
    expect(
      [err.message, err.stack, JSON.stringify(err), String(err.cause)].join(
        ' ',
      ),
    ).not.toContain('tok-q-55ab')
    expect(out.text()).not.toContain('tok-q-55ab')
    expect(store.calls).toEqual([])
  })
})

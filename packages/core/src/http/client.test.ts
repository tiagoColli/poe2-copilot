import { Dispatcher, MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { withLogContext } from '../log-context.ts'
import { createLogger } from '../logger.ts'
import { capture, type Capture } from '../test-capture.ts'
import { createHttpClient, type HttpClient } from './client.ts'
import {
  HttpAuthError,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  HttpNetworkError,
  HttpOriginError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from './errors.ts'
import { DelegatingHandler } from './interceptors/delegating-handler.ts'
import type { SourceSettings } from './sources.ts'

const ORIGIN = 'https://h.test'
const CONTACT = 'dev@example.com'
const UA = `poe2-copilot/9.9.9 (contact: ${CONTACT})`

const sources = {
  fast: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  ninja: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  tight: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }], maxWaitMs: 2000 },
  stop: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }], retryOn429: false },
  pair: { rules: [{ hits: 2, periodS: 8, restrictS: 0 }] },
  pinned: {
    rules: [{ hits: 1, periodS: 2, restrictS: 0 }],
    origin: 'https://s.test',
  },
} satisfies Record<string, SourceSettings>

type Source = keyof typeof sources

let agent: MockAgent
let out: Capture
let client: HttpClient<Source>
let seen: {
  path: string
  at: number
  uas: string[]
  auth: string[]
}[]

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  agent = new MockAgent()
  agent.disableNetConnect()
  out = capture()
  seen = []
  client = createHttpClient<Source>({
    config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'trace', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources,
    dispatcher: agent,
    version: '9.9.9',
  })
})

afterEach(async () => {
  expect(vi.getTimerCount()).toBe(0)
  await agent.close()
  vi.useRealTimers()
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
  headers: Record<string, string> = {},
  { method = 'GET', times = 1 }: { method?: string; times?: number } = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method })
    .reply(
      status,
      opts => {
        seen.push({
          path: opts.path,
          at: Date.now(),
          uas: headerValues(opts.headers, 'user-agent'),
          auth: headerValues(opts.headers, 'authorization'),
        })
        return `body ${String(status)}`
      },
      { headers },
    )
    .times(times)
}

function replyError(
  path: string,
  code: string,
  times = 1,
  { method = 'GET', message = `network ${code}` } = {},
) {
  agent
    .get(ORIGIN)
    .intercept({ path, method })
    .replyWithError(Object.assign(new Error(message), { code }))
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

async function ok(promise: ReturnType<HttpClient<Source>['request']>, ms = 0) {
  const result = await settle(promise, ms)
  if (!result.ok) throw result.error
  await result.value.body.dump()
  return result.value
}

async function failure(promise: Promise<unknown>, ms = 0): Promise<unknown> {
  const result = await settle(promise, ms)
  if (result.ok) throw new Error('expected the request to fail')
  return result.error
}

type Dispatch = Dispatcher['dispatch']

class Wrapped extends Dispatcher {
  readonly #dispatch: Dispatch

  constructor(dispatch: Dispatch) {
    super()
    this.#dispatch = dispatch
  }

  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler,
  ): boolean {
    return this.#dispatch(options, handler)
  }
}

class WithoutRequestStart extends DelegatingHandler {
  override onRequestStart(): void {
    return undefined
  }
}

function clientOn(dispatch: Dispatch): HttpClient<Source> {
  return createHttpClient<Source>({
    config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'trace', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    sources,
    dispatcher: new Wrapped(dispatch),
    version: '9.9.9',
  })
}

function lines() {
  return out.lines().filter(line => line.msg === 'http request')
}

describe('user agent', () => {
  test('sends poe2-copilot/<version> (contact: …) on every attempt, retries included', async () => {
    reply('/a', 429, { 'retry-after': '1' })
    reply('/a', 200)
    await ok(client.get('fast', `${ORIGIN}/a`), 1000)
    expect(seen.map(s => s.uas)).toEqual([[UA], [UA]])
  })

  test("overrides a caller's user-agent", async () => {
    reply('/a', 200)
    await ok(
      client.get('fast', `${ORIGIN}/a`, {
        headers: { 'User-Agent': 'curl/8', accept: 'application/json' },
      }),
    )
    expect(seen.map(s => s.uas)).toEqual([[UA]])
  })
})

describe('responses and logging', () => {
  test('logs one line per attempt with source, url, status, durationMs, waitMs, attempt', async () => {
    reply('/a?league=Standard', 200)
    const response = await ok(
      client.get('fast', `${ORIGIN}/a?league=Standard`, { endpoint: 'items' }),
    )
    expect(response.statusCode).toBe(200)
    expect(lines()).toEqual([
      expect.objectContaining({
        level: 30,
        source: 'fast',
        endpoint: 'items',
        method: 'GET',
        url: `${ORIGIN}/a?league=[REDACTED]`,
        status: 200,
        durationMs: 0,
        waitMs: 0,
        attempt: 1,
      }),
    ])
  })

  test('request() results carry fetchedAt = receive time − Age', async () => {
    reply('/a', 200)
    reply('/b', 200, { age: '30' })
    vi.setSystemTime(50_000)
    const plain = await ok(client.get('fast', `${ORIGIN}/a`))
    const aged = await ok(client.get('fast', `${ORIGIN}/b`))
    expect(plain.fetchedAt).toEqual(new Date(50_000))
    expect(aged.fetchedAt).toEqual(new Date(20_000))
  })

  test('returns a 404 or 500 as a response, with no retry', async () => {
    reply('/a', 404)
    reply('/b', 500)
    expect((await ok(client.get('fast', `${ORIGIN}/a`))).statusCode).toBe(404)
    expect((await ok(client.get('fast', `${ORIGIN}/b`))).statusCode).toBe(500)
    expect(seen).toHaveLength(2)
  })

  test('carries requestId from withLogContext', async () => {
    reply('/a', 429, { 'retry-after': '1' })
    reply('/a', 200)
    await ok(
      withLogContext({ requestId: 'r1' }, () =>
        client.get('fast', `${ORIGIN}/a`),
      ),
      1000,
    )
    replyError('/n', 'EPROTO')
    await failure(
      withLogContext({ requestId: 'r2' }, () =>
        client.get('fast', `${ORIGIN}/n`),
      ),
    )
    reply('/x', 429, { 'retry-after': '60' })
    await failure(
      withLogContext({ requestId: 'r3' }, () =>
        client.get('fast', `${ORIGIN}/x`),
      ),
    )
    expect(lines().map(l => [l.requestId, l.status, l.rejected])).toEqual([
      ['r1', 429, undefined],
      ['r1', 200, undefined],
      ['r2', null, undefined],
      ['r3', 429, undefined],
      ['r3', null, true],
    ])
  })

  test('retries a HEAD and an OPTIONS on 502 and 504', async () => {
    reply('/h', 502, {}, { method: 'HEAD' })
    reply('/h', 200, {}, { method: 'HEAD' })
    reply('/o', 504, {}, { method: 'OPTIONS' })
    reply('/o', 200, {}, { method: 'OPTIONS' })
    await ok(client.request('fast', `${ORIGIN}/h`, { method: 'HEAD' }), 500)
    await ok(client.request('fast', `${ORIGIN}/o`, { method: 'OPTIONS' }), 500)
    expect(seen.map(s => [s.path, s.at])).toEqual([
      ['/h', 0],
      ['/h', 500],
      ['/o', 500],
      ['/o', 1000],
    ])
  })

  test('retries a 503, then a connection error, with growing backoff', async () => {
    reply('/a', 503)
    replyError('/a', 'ECONNRESET')
    reply('/a', 200)
    await ok(client.get('fast', `${ORIGIN}/a`), 1500)
    expect(seen.map(s => s.at)).toEqual([0, 1500])
    expect(lines().map(l => [l.attempt, l.status, l.waitMs])).toEqual([
      [1, 503, 0],
      [2, null, 500],
      [3, 200, 1500],
    ])
  })

  test('an aborted signal rejects without a dispatch', async () => {
    reply('/a', 200)
    const error = await failure(
      client.get('fast', `${ORIGIN}/a`, { signal: AbortSignal.abort() }),
    )
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(0)
    expect(agent.pendingInterceptors()).toHaveLength(1)
  })

  test('rejects an invalid URL without echoing it', async () => {
    const error = await failure(
      client.get('fast', 'not a url?token=tok-bad-55'),
    )
    expect(error).toBeInstanceOf(HttpRequestError)
    expect(error).toMatchObject({ code: 'POE2_HTTP_REQUEST', source: 'fast' })
    const err = error as Error
    const dump = [
      err.message,
      err.stack,
      JSON.stringify(err),
      String(err.cause),
    ]
    expect(dump.join(' ')).not.toContain('tok-bad-55')
    expect(err).not.toHaveProperty('input')
  })

  test('rejects an unknown source with a clear error', async () => {
    const error = await failure(client.get('nope' as Source, `${ORIGIN}/a`))
    expect(error).toBeInstanceOf(HttpRequestError)
    expect((error as Error).message).toBe('nope: unknown HTTP source')
  })

  test('logs a network error', async () => {
    replyError('/a', 'ECONNRESET', 3)
    const error = await failure(client.get('fast', `${ORIGIN}/a`), 1500)
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({
      code: 'POE2_HTTP_NETWORK',
      networkCode: 'ECONNRESET',
      source: 'fast',
      cause: { code: 'ECONNRESET' },
    })
    expect(seen).toHaveLength(0)
    expect(lines()).toHaveLength(3)
    for (const line of lines()) {
      expect(line).toMatchObject({
        status: null,
        errorCode: 'ECONNRESET',
        level: 40,
      })
    }
    expect(lines().map(l => l.attempt)).toEqual([1, 2, 3])
  })
})

describe('network failures', () => {
  test('a POST that cannot connect is an HttpNetworkError after one attempt', async () => {
    replyError('/a', 'ECONNREFUSED', 3, { method: 'POST' })
    const error = await failure(
      client.request('fast', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
    )
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({ networkCode: 'ECONNREFUSED', source: 'fast' })
    expect(lines()).toHaveLength(1)
  })

  test('a host that does not resolve is named by its code, not by the message', async () => {
    replyError('/a?key=tok-q-1', 'ENOTFOUND', 1, {
      message: 'getaddrinfo ENOTFOUND secret-host-9.example',
    })
    const error = await failure(client.get('fast', `${ORIGIN}/a?key=tok-q-1`))
    expect(error).toBeInstanceOf(HttpNetworkError)
    const err = error as HttpNetworkError
    expect(err.message).toBe(
      `fast: network error (ENOTFOUND) for ${ORIGIN}/a?key=[REDACTED]`,
    )
    expect(err.url).toBe(`${ORIGIN}/a?key=[REDACTED]`)
    expect((err.cause as Error).message).toContain('secret-host-9')
    expect(lines()).toHaveLength(1)
  })

  test('an error with no network code is rethrown as it is', async () => {
    replyError('/a', 'EWHATEVER')
    const error = await failure(client.get('fast', `${ORIGIN}/a`))
    expect(error).not.toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({ code: 'EWHATEVER' })
  })

  test('status, auth, request and rate-limit errors keep their class', async () => {
    reply('/s', 503, {}, { times: 3 })
    reply('/d', 401)
    reply('/w', 429, { 'retry-after': '60' })
    const status = await failure(client.get('fast', `${ORIGIN}/s`), 1500)
    const auth = await failure(client.get('fast', `${ORIGIN}/d`))
    const unknown = await failure(client.get('nope' as Source, `${ORIGIN}/a`))
    const wait = await failure(client.get('fast', `${ORIGIN}/w`))
    expect(status).toBeInstanceOf(HttpStatusError)
    expect(auth).toBeInstanceOf(HttpAuthError)
    expect(unknown).toBeInstanceOf(HttpRequestError)
    expect(wait).toBeInstanceOf(RateLimitWaitError)
  })
})

describe('429 and Retry-After', () => {
  test('429 with Retry-After 5 waits 5 s on fake timers, then returns 200', async () => {
    reply('/a', 429, { 'retry-after': '5' })
    reply('/a', 200)
    const pending = settle(client.get('fast', `${ORIGIN}/a`), 4999)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    const result = await pending
    expect(seen).toHaveLength(2)
    expect(seen[1]?.at).toBe(5000)
    if (!result.ok) throw result.error
    expect(result.value.statusCode).toBe(200)
    await result.value.body.dump()
  })

  test('the limiter sees the 429 and both attempts', async () => {
    reply('/a', 429, { 'retry-after': '5' })
    reply('/a', 200)
    await ok(client.get('fast', `${ORIGIN}/a`), 5000)
    expect(lines()).toEqual([
      expect.objectContaining({
        status: 429,
        attempt: 1,
        waitMs: 0,
        level: 40,
      }),
      expect.objectContaining({
        status: 200,
        attempt: 2,
        waitMs: 5000,
        level: 30,
      }),
    ])
  })

  test('429 without Retry-After blocks the policy 60 s', async () => {
    reply('/a', 429)
    reply('/a', 200)
    await ok(client.get('fast', `${ORIGIN}/a`, { maxWaitMs: 120000 }), 60000)
    expect(seen.map(s => s.at)).toEqual([0, 60000])
  })

  test('a GGG-style response changes the wait of the next request', async () => {
    reply('/a', 200, {
      'x-rate-limit-policy': 'P',
      'x-rate-limit-rules': 'Ip',
      'x-rate-limit-ip': '2:10:60',
      'x-rate-limit-ip-state': '1:10:0',
    })
    reply('/a', 200)
    await ok(client.get('fast', `${ORIGIN}/a`))
    await ok(client.get('fast', `${ORIGIN}/a`), 11000)
    expect(seen.map(s => s.at)).toEqual([0, 11000])
    expect(lines()[1]).toMatchObject({ policy: 'P', waitMs: 11000 })
  })

  test('gives up after 3 attempts with HttpStatusError', async () => {
    reply('/a', 429, { 'retry-after': '1' }, { times: 3 })
    const error = await failure(client.get('fast', `${ORIGIN}/a`), 2000)
    expect(error).toBeInstanceOf(HttpStatusError)
    expect(error).toMatchObject({ status: 429, attempts: 3, source: 'fast' })
    expect(lines()).toHaveLength(3)
  })

  test('never retries a POST 429, and the next GET waits for the block', async () => {
    reply('/a', 429, { 'retry-after': '5' }, { method: 'POST' })
    reply('/b', 200)
    const error = await failure(
      client.request('fast', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
    )
    expect(error).toBeInstanceOf(HttpStatusError)
    expect(error).toMatchObject({ status: 429, attempts: 1 })
    await ok(client.get('fast', `${ORIGIN}/b`), 5000)
    expect(seen.map(s => s.at)).toEqual([0, 5000])
  })

  test('retries a 503 after 500 ms of backoff', async () => {
    reply('/a', 503)
    reply('/a', 200)
    const response = await ok(client.get('fast', `${ORIGIN}/a`), 500)
    expect(response.statusCode).toBe(200)
    expect(seen.map(s => s.at)).toEqual([0, 500])
  })
})

describe('a source with retryOn429 false', () => {
  const RULES = { 'x-rate-limit-rules': 'Ip', 'x-rate-limit-policy': 'p' }

  function stopped(error: unknown) {
    expect(error).toBeInstanceOf(RateLimitWaitError)
    return error as RateLimitWaitError
  }

  test('R1: a GET 429 throws RateLimitWaitError with the Retry-After wait, sent once', async () => {
    reply('/a', 429, { 'retry-after': '5' })
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/a`)))
    expect(error).toMatchObject({
      reason: '429',
      neededMs: 5000,
      source: 'stop',
    })
    expect(seen).toHaveLength(1)
  })

  test('R2: a POST 429 throws the same error', async () => {
    reply('/a', 429, { 'retry-after': '5' }, { method: 'POST' })
    const error = stopped(
      await failure(
        client.request('stop', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
      ),
    )
    expect(error).toMatchObject({ reason: '429', neededMs: 5000 })
  })

  test('R3: a 429 without Retry-After blocks 60 s', async () => {
    reply('/a', 429)
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/a`)))
    expect(error.neededMs).toBe(60000)
    expect(seen).toHaveLength(1)
  })

  test('R4: the longer of Retry-After and the -State restriction wins, with the policy', async () => {
    reply('/a', 429, {
      ...RULES,
      'retry-after': '30',
      'x-rate-limit-ip': '5:6:120',
      'x-rate-limit-ip-state': '6:6:120',
    })
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/a`)))
    expect(error).toMatchObject({ neededMs: 120000, policy: 'p' })
  })

  test('R4b: without X-Rate-Limit-Rules the rate-limit headers are ignored', async () => {
    reply('/a', 429, {
      'retry-after': '30',
      'x-rate-limit-policy': 'p',
      'x-rate-limit-ip': '5:6:120',
      'x-rate-limit-ip-state': '6:6:120',
    })
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/a`)))
    expect(error.neededMs).toBe(30000)
    expect(error.policy).toBeUndefined()
  })

  test('R5: a wait over the max wait is reported at once, with no sleep', async () => {
    reply('/a', 429, { 'retry-after': '120' })
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/a`)))
    expect(error).toMatchObject({ neededMs: 120000, maxWaitMs: 30000 })
    expect(Date.now()).toBe(0)
  })

  test('R6: the next GET after a short block sleeps it out, then sends', async () => {
    reply('/a', 429, { 'retry-after': '5' })
    reply('/b', 200)
    await failure(client.get('stop', `${ORIGIN}/a`))
    await ok(client.get('stop', `${ORIGIN}/b`), 5000)
    expect(seen.map(s => s.at)).toEqual([0, 5000])
  })

  test('R7: the next GET after a longer block fails with reason wait and sends nothing', async () => {
    reply('/a', 429, { 'retry-after': '60' })
    await failure(client.get('stop', `${ORIGIN}/a`))
    const error = stopped(await failure(client.get('stop', `${ORIGIN}/b`)))
    expect(error.reason).toBe('wait')
    expect(seen).toHaveLength(1)
  })

  test('R8: a source without the setting still retries a GET 429', async () => {
    reply('/a', 429, { 'retry-after': '1' })
    reply('/a', 200)
    const response = await ok(client.get('fast', `${ORIGIN}/a`), 1000)
    expect(response.statusCode).toBe(200)
  })

  test('R9: a source without the setting gives HttpStatusError for a POST 429', async () => {
    reply('/a', 429, { 'retry-after': '1' }, { method: 'POST' })
    const error = await failure(
      client.request('fast', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
    )
    expect(error).toBeInstanceOf(HttpStatusError)
  })

  test('R10: a 503 is still retried with backoff', async () => {
    reply('/a', 503)
    reply('/a', 200)
    const response = await ok(client.get('stop', `${ORIGIN}/a`), 500)
    expect(response.statusCode).toBe(200)
    expect(seen.map(s => s.at)).toEqual([0, 500])
  })
})

describe('401 and 403', () => {
  test.each([401, 403])(
    '%i makes one attempt and throws HttpAuthError',
    async status => {
      reply('/a?token=t', status, {}, { times: 3 })
      const error = await failure(client.get('fast', `${ORIGIN}/a?token=t`))
      expect(error).toBeInstanceOf(HttpAuthError)
      expect(error).toMatchObject({
        status,
        source: 'fast',
        url: `${ORIGIN}/a?token=[REDACTED]`,
      })
      expect(seen).toHaveLength(1)
    },
  )
})

describe('max wait', () => {
  test('rejects at once when Retry-After exceeds maxWaitMs, with no sleep and one dispatch', async () => {
    reply('/a', 429, { 'retry-after': '60' })
    const error = await failure(client.get('fast', `${ORIGIN}/a`))
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ neededMs: 60000, maxWaitMs: 30000 })
    expect(Date.now()).toBe(0)
    expect(seen).toHaveLength(1)
    expect(lines()).toEqual([
      expect.objectContaining({ status: 429, attempt: 1 }),
      expect.objectContaining({ status: null, rejected: true, attempt: 2 }),
    ])
  })

  test('logs a rejected request', async () => {
    reply('/a', 429, { 'retry-after': '60' })
    reply('/b', 200)
    await failure(client.get('fast', `${ORIGIN}/a`))
    await failure(client.get('fast', `${ORIGIN}/b?k=v`))
    expect(lines()[2]).toMatchObject({
      waitMs: 0,
      durationMs: 0,
      level: 40,
      source: 'fast',
      url: `${ORIGIN}/b?k=[REDACTED]`,
      status: null,
      rejected: true,
      attempt: 1,
      errorCode: 'POE2_RATE_LIMIT_WAIT',
    })
  })

  test('per-request maxWaitMs overrides the config', async () => {
    reply('/a', 429, { 'retry-after': '5' })
    const error = await failure(
      client.get('fast', `${ORIGIN}/a`, { maxWaitMs: 1000 }),
    )
    expect(error).toMatchObject({ neededMs: 5000, maxWaitMs: 1000 })
  })

  test("the source's maxWaitMs is used when the request has none", async () => {
    reply('/a', 429, { 'retry-after': '5' })
    const error = await failure(client.get('tight', `${ORIGIN}/a`))
    expect(error).toMatchObject({ maxWaitMs: 2000 })
  })

  test('the retry wait counts toward the budget', async () => {
    reply('/a', 503)
    reply('/a', 429, { 'retry-after': '5' })
    const error = await failure(
      client.get('fast', `${ORIGIN}/a`, { maxWaitMs: 5000 }),
      500,
    )
    expect(error).toBeInstanceOf(RateLimitWaitError)
    expect(error).toMatchObject({ neededMs: 5000, maxWaitMs: 5000 })
    expect(seen).toHaveLength(2)
  })

  test('a caller woken into a new block waits for it and frees its old slot', async () => {
    reply('/a', 429, { 'retry-after': '9' })
    reply('/a', 200)
    reply('/b', 200)
    reply('/c', 200)
    const calls = ['/a', '/b', '/c'].map(path =>
      settle(client.get('pair', `${ORIGIN}${path}`)),
    )
    await vi.advanceTimersByTimeAsync(9000)
    for (const call of calls) {
      const result = await call
      if (!result.ok) throw result.error
      await result.value.body.dump()
    }
    const at = (path: string) =>
      seen.filter(s => s.path === path).map(s => s.at)
    expect(at('/a')).toEqual([0, 9000])
    expect(at('/b')).toEqual([0])
    expect(at('/c')).toEqual([9000])
  })

  test('three concurrent GETs to a 1:2 source go out at 0, 2 s and 4 s, in call order', async () => {
    for (const path of ['/a', '/b', '/c']) reply(path, 200)
    const calls = ['/a', '/b', '/c'].map(path =>
      settle(client.get('ninja', `${ORIGIN}${path}`)),
    )
    await vi.advanceTimersByTimeAsync(4000)
    for (const call of calls) {
      const result = await call
      if (!result.ok) throw result.error
      await result.value.body.dump()
    }
    expect(seen.map(s => [s.path, s.at])).toEqual([
      ['/a', 0],
      ['/b', 2000],
      ['/c', 4000],
    ])
  })
})

describe('secrets', () => {
  const HEADER_SECRET = 'tok-hdr-91ab'
  const QUERY_SECRET = 'tok-q-77cd'
  const url = `${ORIGIN}/s?token=${QUERY_SECRET}&league=Standard`
  const path = `/s?token=${QUERY_SECRET}&league=Standard`
  const init = { headers: { authorization: `Bearer ${HEADER_SECRET}` } }

  function expectClean(...extra: unknown[]) {
    const text =
      out.text() +
      extra
        .map(e => {
          const err = e as Error
          return [JSON.stringify(e), String(e), err.stack, String(err.cause)]
        })
        .flat()
        .join(' ')
    expect(text).not.toContain(HEADER_SECRET)
    expect(text).not.toContain(QUERY_SECRET)
  }

  test('never logs an Authorization header value or a query token', async () => {
    reply(path, 200)
    await ok(client.get('fast', url, init))

    reply(path, 429, { 'retry-after': '1' })
    reply(path, 200)
    await ok(client.get('fast', url, init), 1000)

    reply(path, 401)
    const auth = await failure(client.get('fast', url, init))

    reply(path, 429, { 'retry-after': '60' })
    const rejected = await failure(client.get('fast', url, init))

    expect(lines()).toHaveLength(6)
    expect(seen.map(s => s.auth)).toEqual(
      Array.from({ length: 5 }, () => [`Bearer ${HEADER_SECRET}`]),
    )
    expectClean(auth, rejected)
  })

  test('error messages carry the scrubbed URL only', async () => {
    reply(path, 403)
    reply(path, 503, {}, { times: 3 })
    const auth = await failure(client.get('fast', url, init))
    const status = await failure(client.get('fast', url, init), 1500)
    expect(status).toBeInstanceOf(HttpStatusError)
    for (const error of [auth, status]) {
      expect((error as Error).message).toContain(
        `${ORIGIN}/s?token=[REDACTED]&league=[REDACTED]`,
      )
    }
    expectClean(auth, status)
  })
})

describe('send time', () => {
  const withoutRequestStart: Dispatch = (options, handler) =>
    agent.dispatch(options, new WithoutRequestStart(handler))

  const rateHeaders = {
    'x-rate-limit-policy': 'P',
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': '5:10:60',
    'x-rate-limit-ip-state': '1:10:0',
  }

  test('two answered requests are dispatched one period apart', async () => {
    reply('/a', 200, {}, { times: 2 })
    const first = client.get('ninja', `${ORIGIN}/a`)
    const second = client.get('ninja', `${ORIGIN}/a`)
    await ok(first)
    await ok(second, 2000)
    expect(seen.map(s => s.at)).toEqual([0, 2000])
  })

  test('a request that fails with no response still counts from its failure', async () => {
    replyError('/a', 'ECONNREFUSED', 1, { method: 'POST' })
    reply('/a', 200)
    const error = await failure(
      client.request('ninja', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
      700,
    )
    expect(error).toBeInstanceOf(HttpNetworkError)
    await ok(client.get('ninja', `${ORIGIN}/a`), 1300)
    expect(seen.map(s => s.at)).toEqual([2000])
  })

  test('a dispatch that throws still counts from its failure', async () => {
    let calls = 0
    const http = clientOn((options, handler) => {
      calls += 1
      if (calls === 1) throw new Error('dispatch failed')
      return agent.dispatch(options, handler)
    })
    reply('/a', 200)
    const error = await failure(
      http.request('ninja', `${ORIGIN}/a`, { method: 'POST', body: '{}' }),
    )
    expect(error).toMatchObject({ message: 'dispatch failed' })
    await ok(http.get('ninja', `${ORIGIN}/a`), 2000)
    expect(seen.map(s => s.at)).toEqual([2000])
  })

  test('without a request start the hit is stamped when the response starts', async () => {
    const http = clientOn(withoutRequestStart)
    reply('/a', 200, {}, { times: 2 })
    await ok(http.get('ninja', `${ORIGIN}/a`))
    await ok(http.get('ninja', `${ORIGIN}/a`), 2000)
    expect(seen.map(s => s.at)).toEqual([0, 2000])
  })

  test('a call refused for its budget leaves no hit behind a request on its way', async () => {
    const heldBack: (() => void)[] = []
    const http = clientOn((options, handler) => {
      heldBack.push(() => agent.dispatch(options, handler))
      return true
    })
    reply('/a', 200, {}, { times: 2 })
    const first = http.get('ninja', `${ORIGIN}/a`)
    await vi.advanceTimersByTimeAsync(500)
    const refused = await failure(
      http.get('ninja', `${ORIGIN}/a`, { maxWaitMs: 1000 }),
    )
    expect(refused).toBeInstanceOf(RateLimitWaitError)
    expect(refused).toMatchObject({ neededMs: 2000 })

    await vi.advanceTimersByTimeAsync(500)
    for (const dispatch of heldBack.splice(0)) dispatch()
    await ok(first)
    const next = http.get('ninja', `${ORIGIN}/a`)
    await vi.advanceTimersByTimeAsync(2000)
    for (const dispatch of heldBack.splice(0)) dispatch()
    await ok(next)
    expect(seen.map(s => s.at)).toEqual([1000, 3000])
  })

  test('each attempt of a retried request is its own hit', async () => {
    reply('/a', 503)
    reply('/a', 200, {}, { times: 2 })
    await ok(client.get('ninja', `${ORIGIN}/a`), 2000)
    await ok(client.get('ninja', `${ORIGIN}/a`), 2000)
    expect(seen.map(s => s.at)).toEqual([0, 2000, 4000])
  })

  test("State padding counts the request's own hit as sent", async () => {
    const http = clientOn(withoutRequestStart)
    reply('/a', 200, rateHeaders)
    reply('/a', 200, {}, { times: 4 })
    await ok(http.get('fast', `${ORIGIN}/a`))
    const more = [1, 2, 3, 4].map(() => http.get('fast', `${ORIGIN}/a`))
    await Promise.all(more.slice(0, 3).map(pending => ok(pending)))
    expect(seen.map(s => s.at)).toEqual([0, 0, 0, 0])
    await ok(more[3] ?? Promise.reject(new Error('no fourth call')), 11000)
    expect(seen.map(s => s.at)).toEqual([0, 0, 0, 0, 11000])
  })
})

describe('origin pin', () => {
  const PINNED = 'https://s.test'
  let dispatched: { origin: string; path: string; at: number }[]
  let http: HttpClient<Source>

  beforeEach(() => {
    dispatched = []
    http = clientOn((options, handler) => {
      dispatched.push({
        origin: String(options.origin),
        path: options.path,
        at: Date.now(),
      })
      return agent.dispatch(options, handler)
    })
  })

  function answer(origin: string, path: string, method = 'GET') {
    agent.get(origin).intercept({ path, method }).reply(200, 'ok')
  }

  test.each([
    ['https://s.test/list?x=1', '/list?x=1'],
    ['https://S.TEST:443/list', '/list'],
    ['https://s.test\\@evil.test/list', '/@evil.test/list'],
    ['https://s.test#@evil.test/', '/'],
  ])('%s is sent to the pinned origin', async (url, path) => {
    answer(PINNED, path)
    await ok(http.get('pinned', url))
    expect(dispatched).toEqual([{ origin: PINNED, path, at: 0 }])
  })

  test.each([
    ['another scheme', 'http://s.test/list'],
    ['another port', 'https://s.test:8443/list'],
    ['a subdomain', 'https://api.s.test/list'],
    [
      'a host that starts with the pinned name',
      'https://s.test.evil.test/list',
    ],
    ['an encoded dot in the host', 'https://s.test%2eevil.test/x'],
    ['the pinned name as userinfo', 'https://s.test@evil.test/list'],
    ['a blob URL on the pinned origin', 'blob:https://s.test/list'],
    ['a trailing dot', 'https://s.test./list'],
  ])(
    '%s is refused with HttpOriginError and nothing is dispatched',
    async (_name, url) => {
      const error = await failure(http.get('pinned', url))
      expect(error).toBeInstanceOf(HttpOriginError)
      expect(dispatched).toEqual([])
    },
  )

  test('a URL object on another origin is refused', async () => {
    const error = await failure(
      http.get('pinned', new URL('https://evil.test/list')),
    )
    expect(error).toBeInstanceOf(HttpOriginError)
    expect(dispatched).toEqual([])
  })

  test('a POST to another origin is refused', async () => {
    const error = await failure(
      http.request('pinned', 'https://evil.test/list', {
        method: 'POST',
        body: '{}',
      }),
    )
    expect(error).toBeInstanceOf(HttpOriginError)
    expect(dispatched).toEqual([])
  })

  test('the error names the source and the pinned origin', async () => {
    const error = await failure(http.get('pinned', 'http://s.test/list'))
    expect(error).toMatchObject({
      name: 'HttpOriginError',
      code: 'POE2_HTTP_ORIGIN',
      source: 'pinned',
      origin: PINNED,
    })
  })

  test('no part of the refused URL is in the error', async () => {
    const error = await failure(
      http.get(
        'pinned',
        'https://tok-u:tok-p@evil.test/tok-path?k=tok-q#tok-f',
      ),
    )
    expect(error).toBeInstanceOf(HttpOriginError)
    const err = error as Error
    const dump = [
      err.message,
      err.stack,
      JSON.stringify(err),
      JSON.stringify(Object.entries(err)),
      String(err.cause),
    ].join(' ')
    expect(dump).not.toContain('tok-')
    expect(dump).not.toContain('evil.test')
    expect(err).not.toHaveProperty('url')
  })

  test('a source without an origin is not pinned', async () => {
    answer('https://one.test', '/a')
    answer('https://two.test', '/a')
    await ok(http.get('fast', 'https://one.test/a'))
    await ok(http.get('fast', 'https://two.test/a'))
    expect(dispatched.map(d => d.origin)).toEqual([
      'https://one.test',
      'https://two.test',
    ])
  })

  test('a refusal reserves no rate-limit slot', async () => {
    answer(PINNED, '/list')
    const refused = await failure(http.get('pinned', 'https://evil.test/list'))
    expect(refused).toBeInstanceOf(HttpOriginError)
    await ok(http.get('pinned', `${PINNED}/list`))
    expect(dispatched).toEqual([{ origin: PINNED, path: '/list', at: 0 }])
  })

  test('refuses a pathofexile.com forum URL before any request', async () => {
    const url = 'https://www.pathofexile.com/forum/view-thread/1?k=tok-q'
    for (const call of [
      () => http.get('fast', url),
      () => http.request('fast', url, { method: 'POST', body: '{}' }),
      () => http.getCached('fast', url),
    ]) {
      const error = await failure(call())
      expect(error).toBeInstanceOf(HttpForbiddenUrlError)
      expect(error).toMatchObject({
        code: 'POE2_HTTP_FORBIDDEN_URL',
        source: 'fast',
      })
      expect((error as Error).message).not.toContain('tok-q')
    }
    expect(dispatched).toEqual([])
  })

  test('the forum guard runs before the origin pin', async () => {
    const error = await failure(
      http.get('pinned', 'https://pathofexile.com/forum'),
    )
    expect(error).toBeInstanceOf(HttpForbiddenUrlError)
    expect(dispatched).toEqual([])
  })

  describe('the deny list', () => {
    const POB = 'https://maxroll.gg/poe2/api/pob'

    test('C1 a denied host is refused for every source, before any dispatch', async () => {
      const error = await failure(
        http.get('fast', 'https://maxroll.gg/poe2/build-guides/x'),
      )
      expect(error).toBeInstanceOf(HttpDeniedHostError)
      expect(error).toMatchObject({
        code: 'POE2_HTTP_DENIED_HOST',
        source: 'fast',
        host: 'maxroll.gg',
      })
      expect(dispatched).toEqual([])
    })

    test('C2 the Maxroll PoB route maxroll.gg/poe2/api/pob is refused by get, request and getCached', async () => {
      for (const call of [
        () => http.get('fast', POB),
        () => http.request('fast', POB, { method: 'POST', body: '{}' }),
        () => http.getCached('fast', POB),
      ]) {
        const error = await failure(call())
        expect(error).toBeInstanceOf(HttpDeniedHostError)
      }
      expect(dispatched).toEqual([])
    })

    test('C3 the deny list runs before the origin pin', async () => {
      const error = await failure(
        http.get('pinned', 'https://www.mobalytics.gg/x'),
      )
      expect(error).toBeInstanceOf(HttpDeniedHostError)
      expect(error).toMatchObject({ host: 'www.mobalytics.gg' })
      expect(dispatched).toEqual([])
    })

    test('C4 a source pinned to a denied origin is still refused', async () => {
      const pinnedToMaxroll = createHttpClient<'guides'>({
        config: { HTTP_CONTACT: CONTACT, HTTP_MAX_WAIT_MS: 30000 },
        logger: createLogger(
          { level: 'trace', nodeEnv: 'test', secrets: {} },
          out.stream,
        ),
        sources: {
          guides: {
            rules: [{ hits: 100, periodS: 1, restrictS: 0 }],
            origin: 'https://maxroll.gg',
          },
        },
        dispatcher: new Wrapped((options, handler) => {
          dispatched.push({
            origin: String(options.origin),
            path: options.path,
            at: Date.now(),
          })
          return agent.dispatch(options, handler)
        }),
        version: '9.9.9',
      })
      const error = await failure(
        pinnedToMaxroll.get('guides', 'https://maxroll.gg/poe2'),
      )
      expect(error).toBeInstanceOf(HttpDeniedHostError)
      expect(dispatched).toEqual([])
    })

    test('C5 an unknown source is refused as unknown first', async () => {
      const error = await failure(
        http.get('nope' as Source, 'https://maxroll.gg/'),
      )
      expect(error).toBeInstanceOf(HttpRequestError)
      expect((error as Error).message).toBe('nope: unknown HTTP source')
    })

    test('C6 a forum URL is still refused as the forum', async () => {
      const error = await failure(
        http.get('fast', 'https://www.pathofexile.com/forum'),
      )
      expect(error).toBeInstanceOf(HttpForbiddenUrlError)
    })

    test('C7 the error names the host and no other part of the URL', async () => {
      const error = await failure(
        http.get(
          'fast',
          'https://tok-u:tok-p@maxroll.gg/tok-path?k=tok-q#tok-f',
        ),
      )
      expect(error).toBeInstanceOf(HttpDeniedHostError)
      const err = error as Error
      expect(err.message).toBe(
        'fast: request refused, maxroll.gg is a links-only site',
      )
      const dump = [
        err.message,
        err.stack,
        JSON.stringify(err),
        JSON.stringify(Object.entries(err)),
        String(err.cause),
      ].join(' ')
      expect(dump).not.toContain('tok-')
      expect(err).not.toHaveProperty('url')
      expect(
        lines()
          .map(line => JSON.stringify(line))
          .join(' '),
      ).not.toContain('tok-')
    })

    test('C8 a refusal reserves no rate-limit slot', async () => {
      answer(PINNED, '/list')
      const refused = await failure(http.get('pinned', POB))
      expect(refused).toBeInstanceOf(HttpDeniedHostError)
      await ok(http.get('pinned', `${PINNED}/list`))
      expect(dispatched).toEqual([{ origin: PINNED, path: '/list', at: 0 }])
    })

    test.each([301, 302, 303, 307, 308])(
      'C9 C10 a %i from an allowed host to maxroll.gg is returned, not followed',
      async status => {
        agent
          .get('https://one.test')
          .intercept({ path: '/a', method: 'GET' })
          .reply(status, '', { headers: { location: POB } })
        const response = await ok(http.get('fast', 'https://one.test/a'))
        expect(response.statusCode).toBe(status)
        expect(dispatched.map(d => d.origin)).toEqual(['https://one.test'])
      },
    )

    test.each([301, 302, 303, 307, 308])(
      'C10 getCached returns a %i to maxroll.gg without following it',
      async status => {
        agent
          .get('https://one.test')
          .intercept({ path: '/b', method: 'GET' })
          .reply(status, '', { headers: { location: POB } })
        const response = await http.getCached('fast', 'https://one.test/b')
        expect(response.statusCode).toBe(status)
        expect(dispatched.map(d => d.origin)).toEqual(['https://one.test'])
      },
    )

    test('C11 a host that only ends with the same letters is sent', async () => {
      answer('https://notmaxroll.gg', '/a')
      await ok(http.get('fast', 'https://notmaxroll.gg/a'))
      expect(dispatched.map(d => d.origin)).toEqual(['https://notmaxroll.gg'])
    })
  })

  test('an unknown source and a URL that does not parse are still request errors', async () => {
    const unknown = await failure(
      http.get('nope' as Source, 'https://evil.test/list'),
    )
    expect(unknown).toBeInstanceOf(HttpRequestError)
    expect((unknown as Error).message).toBe('nope: unknown HTTP source')
    const invalid = await failure(http.get('pinned', 'not a url'))
    expect(invalid).toBeInstanceOf(HttpRequestError)
    expect((invalid as Error).message).toBe('pinned: invalid URL')
  })
})

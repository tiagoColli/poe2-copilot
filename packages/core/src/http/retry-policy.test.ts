import type { Dispatcher, RetryHandler } from 'undici'
import { describe, expect, test, vi } from 'vitest'
import type { CallContext, Clock } from './context.ts'
import { RateLimitWaitError } from './errors.ts'
import { backoffMs, createRetryCallback } from './retry-policy.ts'

function fakeClock() {
  const sleeps: number[] = []
  const clock: Clock = {
    now: () => 0,
    sleep: ms => {
      sleeps.push(ms)
      return Promise.resolve()
    },
  }
  return { clock, sleeps }
}

function ctx(overrides: Partial<CallContext> = {}): CallContext {
  return {
    source: 'ggg',
    endpoint: 'default',
    method: 'GET',
    url: 'https://h.test/p',
    maxWaitMs: 10000,
    waitedMs: 0,
    attempt: 1,
    log: () => undefined,
    ...overrides,
  }
}

function statusError(statusCode: number): Error {
  return Object.assign(new Error('Request failed'), {
    code: 'UND_ERR_REQ_RETRY',
    statusCode,
  })
}

function codeError(code: string): Error {
  return Object.assign(new Error(code), { code })
}

async function decide(
  err: Error,
  {
    counter = 1,
    method = 'GET',
    call = ctx(),
  }: { counter?: number; method?: Dispatcher.HttpMethod; call?: CallContext },
) {
  const { clock, sleeps } = fakeClock()
  const retry = createRetryCallback({ clock })
  const cb = vi.fn<RetryHandler.OnRetryCallback>()
  retry(
    err,
    { state: { counter }, opts: { method, path: '/p', poe2: call } as never },
    cb,
  )
  await vi.waitFor(() => {
    expect(cb).toHaveBeenCalledTimes(1)
  })
  return { result: cb.mock.calls[0]?.[0], sleeps, call }
}

describe('retry callback', () => {
  test('passes a RateLimitWaitError through with no sleep', async () => {
    const err = new RateLimitWaitError('ggg', undefined, 60000, 30000)
    const { result, sleeps } = await decide(err, {})
    expect(result).toBe(err)
    expect(sleeps).toEqual([])
  })

  test('retries a GET 429 at once (the limiter owns the wait)', async () => {
    const { result, sleeps } = await decide(statusError(429), {})
    expect(result).toBeNull()
    expect(sleeps).toEqual([])
  })

  test('R1: a GET 429 on a call flagged retryOn429 false ends the call', async () => {
    const err = statusError(429)
    const { result, sleeps } = await decide(err, {
      call: ctx({ retryOn429: false }),
    })
    expect(result).toBe(err)
    expect(sleeps).toEqual([])
  })

  test('R9: a call flagged retryOn429 true retries a GET 429', async () => {
    const { result } = await decide(statusError(429), {
      call: ctx({ retryOn429: true }),
    })
    expect(result).toBeNull()
  })

  test('never retries a POST', async () => {
    const err = statusError(429)
    const { result } = await decide(err, { method: 'POST' })
    expect(result).toBe(err)
  })

  test('backs off on a 503 through the clock and counts the wait', async () => {
    const { result, sleeps, call } = await decide(statusError(503), {})
    expect(result).toBeNull()
    expect(sleeps).toEqual([500])
    expect(call.waitedMs).toBe(500)
  })

  test('stops when the backoff does not fit the remaining budget', async () => {
    const err = statusError(503)
    const { result, sleeps, call } = await decide(err, {
      counter: 2,
      call: ctx({ maxWaitMs: 10000, waitedMs: 9400 }),
    })
    expect(result).toBe(err)
    expect(sleeps).toEqual([])
    expect(call.waitedMs).toBe(9400)
  })

  test('stops after 2 retries', async () => {
    const err = statusError(503)
    const { result, sleeps } = await decide(err, { counter: 3 })
    expect(result).toBe(err)
    expect(sleeps).toEqual([])
  })

  test('backs off on a socket error and stops on an unknown code', async () => {
    expect((await decide(codeError('UND_ERR_SOCKET'), {})).result).toBeNull()
    const unknown = codeError('EPROTO')
    expect((await decide(unknown, {})).result).toBe(unknown)
  })

  test.each([
    ['status 502', statusError(502)],
    ['status 504', statusError(504)],
    ['ECONNRESET', codeError('ECONNRESET')],
    ['ECONNREFUSED', codeError('ECONNREFUSED')],
    ['ETIMEDOUT', codeError('ETIMEDOUT')],
    ['UND_ERR_HEADERS_TIMEOUT', codeError('UND_ERR_HEADERS_TIMEOUT')],
  ])('backs off on %s', async (_name, err) => {
    const { result, sleeps } = await decide(err, {})
    expect(result).toBeNull()
    expect(sleeps).toEqual([500])
  })

  test.each(['HEAD', 'OPTIONS', 'get'] as const)(
    'retries a %s',
    async method => {
      const { result } = await decide(statusError(503), { method })
      expect(result).toBeNull()
    },
  )

  test.each(['PUT', 'DELETE', 'PATCH'] as const)(
    'never retries a %s',
    async method => {
      const err = statusError(503)
      expect((await decide(err, { method })).result).toBe(err)
    },
  )

  test('stops on a status it does not retry', async () => {
    const err = statusError(500)
    expect((await decide(err, {})).result).toBe(err)
  })

  test('stops on an error with no code or status', async () => {
    const err = new Error('boom')
    expect((await decide(err, {})).result).toBe(err)
  })

  test('backoff doubles and is capped at 5 s', () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([
      500, 1000, 2000, 4000, 5000,
    ])
  })
})

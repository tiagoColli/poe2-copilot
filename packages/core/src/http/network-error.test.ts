import { describe, expect, test } from 'vitest'
import {
  HttpAuthError,
  HttpNetworkError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from './errors.ts'
import {
  NETWORK_CODES,
  networkCode,
  readBody,
  toNetworkError,
} from './network-error.ts'
import { BACKOFF_CODES } from './retry-policy.ts'

function coded(code: unknown, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error('boom'), { code, ...extra })
}

describe('networkCode', () => {
  test('a refused connection is a network failure', () => {
    expect(networkCode(coded('ECONNREFUSED'))).toBe('ECONNREFUSED')
  })

  test.each([
    'ECONNRESET',
    'ETIMEDOUT',
    'UND_ERR_SOCKET',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ENETDOWN',
    'ENETUNREACH',
    'EHOSTDOWN',
    'EHOSTUNREACH',
    'EPIPE',
  ])('%s is a network failure', code => {
    expect(networkCode(coded(code))).toBe(code)
  })

  test('the retry policy has codes to check', () => {
    expect(BACKOFF_CODES.size).toBeGreaterThan(0)
  })

  test.each([...BACKOFF_CODES])(
    'the retried code %s is a network failure',
    code => {
      expect(NETWORK_CODES.has(code)).toBe(true)
      expect(networkCode(coded(code))).toBe(code)
    },
  )

  test.each([200, 503, undefined])(
    'a retry error is a network failure whatever its status (%s)',
    statusCode => {
      const error = coded(
        'UND_ERR_REQ_RETRY',
        statusCode === undefined ? {} : { statusCode },
      )
      expect(networkCode(error)).toBe('UND_ERR_REQ_RETRY')
    },
  )

  test('an abort is not a network failure', () => {
    expect(
      networkCode(new DOMException('aborted', 'AbortError')),
    ).toBeUndefined()
    expect(networkCode(coded('UND_ERR_ABORTED'))).toBeUndefined()
  })

  test('a missing snapshot is not a network failure', () => {
    expect(networkCode(coded('UND_ERR'))).toBeUndefined()
  })

  test.each([
    new RateLimitWaitError('s', undefined, 2, 1),
    new HttpStatusError('s', 503, 3, 'https://h.test/'),
    new HttpAuthError('s', 401, 'https://h.test/'),
    new HttpRequestError('s', 's: unknown HTTP source'),
    new HttpNetworkError('s', 'ECONNRESET', 'https://h.test/', new Error('x')),
    Object.assign(new HttpRequestError('s', 'x'), { networkCode: 'EPIPE' }),
  ])('a client error is never wrapped again ($name)', error => {
    expect(networkCode(error)).toBeUndefined()
    expect(toNetworkError(error, 's', 'https://h.test/')).toBe(error)
  })

  test.each([
    new Error('no code'),
    coded(42),
    'text',
    null,
    undefined,
    { code: 'ECONNREFUSED' },
  ])('%s is not a network failure', value => {
    expect(networkCode(value)).toBeUndefined()
  })

  test("only the error's own code counts, not its cause's", () => {
    const error = new TypeError('fetch failed', {
      cause: coded('ECONNREFUSED'),
    })
    expect(networkCode(error)).toBeUndefined()
  })
})

describe('toNetworkError', () => {
  test('wraps a network failure without its message or the query values', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED tok-msg-7'), {
      code: 'ECONNREFUSED',
    })
    const error = toNetworkError(cause, 'demo', 'https://h.test/a?key=tok-q-1')
    expect(error).toBeInstanceOf(HttpNetworkError)
    expect(error).toMatchObject({
      name: 'HttpNetworkError',
      code: 'POE2_HTTP_NETWORK',
      source: 'demo',
      networkCode: 'ECONNREFUSED',
      url: 'https://h.test/a?key=[REDACTED]',
      message:
        'demo: network error (ECONNREFUSED) for https://h.test/a?key=[REDACTED]',
    })
    const wrapped = error as HttpNetworkError
    expect(wrapped.cause).toBe(cause)
    expect(`${wrapped.message} ${wrapped.url}`).not.toMatch(/tok-msg-7|tok-q-1/)
  })

  test('returns any other error as it is', () => {
    const error = new Error('nope')
    expect(toNetworkError(error, 'demo', 'https://h.test/')).toBe(error)
  })
})

describe('readBody', () => {
  test('returns the bytes as a Buffer', async () => {
    const body = await readBody(
      { body: { bytes: () => Promise.resolve(new Uint8Array([1, 2, 3])) } },
      { source: 'demo', url: 'https://h.test/' },
    )
    expect(Buffer.isBuffer(body)).toBe(true)
    expect([...body]).toEqual([1, 2, 3])
  })

  test('a read that fails with a network code is an HttpNetworkError', async () => {
    const failing = {
      body: { bytes: () => Promise.reject(coded('UND_ERR_SOCKET')) },
    }
    await expect(
      readBody(failing, { source: 'demo', url: 'https://h.test/a?k=tok-q-1' }),
    ).rejects.toMatchObject({
      name: 'HttpNetworkError',
      networkCode: 'UND_ERR_SOCKET',
      url: 'https://h.test/a?k=[REDACTED]',
    })
  })

  test('any other read failure is rethrown as it is', async () => {
    const error = new Error('nope')
    await expect(
      readBody(
        { body: { bytes: () => Promise.reject(error) } },
        { source: 'demo', url: 'https://h.test/' },
      ),
    ).rejects.toBe(error)
  })
})

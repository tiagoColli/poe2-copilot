import { describe, expect, test } from 'vitest'
import {
  HttpAuthError,
  HttpClientError,
  HttpDeniedHostError,
  HttpForbiddenUrlError,
  HttpOriginError,
  HttpStatusError,
  RateLimitWaitError,
} from './errors.ts'

describe('HTTP client errors', () => {
  test('RateLimitWaitError names source, policy, needed and max wait', () => {
    const error = new RateLimitWaitError('trade2', 'trade-search', 60000, 30000)
    expect(error).toBeInstanceOf(HttpClientError)
    expect(error).toMatchObject({
      name: 'RateLimitWaitError',
      code: 'POE2_RATE_LIMIT_WAIT',
      source: 'trade2',
      policy: 'trade-search',
      neededMs: 60000,
      maxWaitMs: 30000,
    })
    expect(error.message).toContain('trade2')
    expect(error.message).toContain('trade-search')
    expect(error.message).toContain('60000')
    expect(error.message).toContain('30000')
  })

  test('RateLimitWaitError without a policy says default', () => {
    expect(
      new RateLimitWaitError('poe-ninja', undefined, 4000, 3000).message,
    ).toContain('policy default')
  })

  test('E1–E3: a 429 reason says the source was rate limited and gives only the wait', () => {
    const e1 = new RateLimitWaitError('trade2', 'p', 2000, 30000, '429')
    expect(e1.reason).toBe('429')
    expect(e1.message).toContain('rate limited (HTTP 429')
    expect(e1.message).toContain('2000 ms')
    expect(e1.message).not.toContain('allowed')
    const e2 = new RateLimitWaitError('trade2', 'p', 2000, 30000)
    expect(e2.reason).toBe('wait')
    expect(e2.message).toContain('more than the 30000 ms allowed')
    expect(
      new RateLimitWaitError('trade2', undefined, 1, 2, '429').message,
    ).toContain('policy default')
  })

  test('HttpAuthError carries source, status and url', () => {
    const error = new HttpAuthError('ggg', 401, 'https://h.test/p')
    expect(error).toBeInstanceOf(HttpClientError)
    expect(error).toMatchObject({
      name: 'HttpAuthError',
      code: 'POE2_HTTP_AUTH',
      source: 'ggg',
      status: 401,
      url: 'https://h.test/p',
    })
    expect(error.message).toBe('ggg: HTTP 401 for https://h.test/p')
  })

  test('HttpOriginError carries the source and the pinned origin, and no URL', () => {
    const error = new HttpOriginError('poe-ninja', 'https://poe.ninja')
    expect(error).toBeInstanceOf(HttpClientError)
    expect(error).toMatchObject({
      name: 'HttpOriginError',
      code: 'POE2_HTTP_ORIGIN',
      source: 'poe-ninja',
      origin: 'https://poe.ninja',
    })
    expect(error.message).toBe(
      'poe-ninja: request refused, the URL is not on https://poe.ninja',
    )
    expect(error).not.toHaveProperty('url')
  })

  test('HttpForbiddenUrlError names the source, or where it was refused, and no URL', () => {
    const plain = new HttpForbiddenUrlError('ggg')
    expect(plain).toBeInstanceOf(HttpClientError)
    expect(plain).toMatchObject({
      name: 'HttpForbiddenUrlError',
      code: 'POE2_HTTP_FORBIDDEN_URL',
      source: 'ggg',
    })
    expect(plain.message).toBe(
      'ggg: request refused, the Path of Exile forum may not be fetched',
    )
    expect(plain).not.toHaveProperty('url')
    expect(new HttpForbiddenUrlError('ggg', 'ggg page').message).toBe(
      'ggg page: request refused, the Path of Exile forum may not be fetched',
    )
  })

  test('HttpDeniedHostError names the source or where, and the host, and no URL', () => {
    const plain = new HttpDeniedHostError('ggg', 'maxroll.gg')
    expect(plain).toBeInstanceOf(HttpClientError)
    expect(plain).toMatchObject({
      name: 'HttpDeniedHostError',
      code: 'POE2_HTTP_DENIED_HOST',
      source: 'ggg',
      host: 'maxroll.gg',
    })
    expect(plain.message).toBe(
      'ggg: request refused, maxroll.gg is a links-only site',
    )
    expect(plain).not.toHaveProperty('url')
    expect(
      new HttpDeniedHostError('ggg', 'maxroll.gg', 'ggg page').message,
    ).toBe('ggg page: request refused, maxroll.gg is a links-only site')
  })

  test('HttpStatusError carries status and attempts', () => {
    const error = new HttpStatusError('ggg', 429, 3, 'https://h.test/p')
    expect(error).toBeInstanceOf(HttpClientError)
    expect(error).toMatchObject({
      name: 'HttpStatusError',
      code: 'POE2_HTTP_STATUS',
      status: 429,
      attempts: 3,
    })
    expect(error.message).toBe(
      'ggg: HTTP 429 for https://h.test/p after 3 attempts',
    )
  })
})

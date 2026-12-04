import { describe, expect, test } from 'vitest'
import {
  parseRateLimitHeaders,
  parseRetryAfter,
  parseRuleTuples,
} from './rate-limit-headers.ts'

describe('parseRuleTuples', () => {
  test('parses the trade2 search rule with its 6 h tuple', () => {
    const tuples = parseRuleTuples(
      '5:10:60,15:60:300,30:300:1800,600:21600:3600',
    )
    expect(tuples).toEqual([
      { hits: 5, periodS: 10, restrictS: 60 },
      { hits: 15, periodS: 60, restrictS: 300 },
      { hits: 30, periodS: 300, restrictS: 1800 },
      { hits: 600, periodS: 21600, restrictS: 3600 },
    ])
  })

  test('ignores malformed tuples', () => {
    expect(parseRuleTuples('8:10:60,bad,3:x:1,')).toEqual([
      { hits: 8, periodS: 10, restrictS: 60 },
    ])
  })

  test('returns no tuples for an empty or missing value', () => {
    expect(parseRuleTuples('')).toEqual([])
    expect(parseRuleTuples(undefined)).toEqual([])
  })
})

describe('parseRateLimitHeaders', () => {
  test('returns undefined without a rules header', () => {
    expect(
      parseRateLimitHeaders({ 'content-type': 'application/json' }),
    ).toBeUndefined()
  })

  test('parses policy, rules, limits and state', () => {
    expect(
      parseRateLimitHeaders({
        'x-rate-limit-policy': 'trade-fetch-request-limit',
        'x-rate-limit-rules': 'Ip',
        'x-rate-limit-ip': '12:4:10,16:12:300,50:300:300,1000:21600:1800',
        'x-rate-limit-ip-state': '1:4:0,1:12:0,1:300:0,1:21600:0',
      }),
    ).toEqual({
      policy: 'trade-fetch-request-limit',
      rules: {
        ip: {
          limits: [
            { hits: 12, periodS: 4, restrictS: 10 },
            { hits: 16, periodS: 12, restrictS: 300 },
            { hits: 50, periodS: 300, restrictS: 300 },
            { hits: 1000, periodS: 21600, restrictS: 1800 },
          ],
          state: [
            { hits: 1, periodS: 4, restrictS: 0 },
            { hits: 1, periodS: 12, restrictS: 0 },
            { hits: 1, periodS: 300, restrictS: 0 },
            { hits: 1, periodS: 21600, restrictS: 0 },
          ],
        },
      },
    })
  })

  test('parses several rules with lower-cased names', () => {
    const parsed = parseRateLimitHeaders({
      'x-rate-limit-policy': 'trade-search-request-limit',
      'x-rate-limit-rules': 'Ip,Account',
      'x-rate-limit-ip': '5:10:60',
      'x-rate-limit-ip-state': '2:10:0',
      'x-rate-limit-account': '3:5:60',
      'x-rate-limit-account-state': '1:5:0',
    })
    expect(parsed?.policy).toBe('trade-search-request-limit')
    expect(Object.keys(parsed?.rules ?? {})).toEqual(['ip', 'account'])
    expect(parsed?.rules.account).toEqual({
      limits: [{ hits: 3, periodS: 5, restrictS: 60 }],
      state: [{ hits: 1, periodS: 5, restrictS: 0 }],
    })
  })

  test('leaves out a named rule whose header is missing', () => {
    const parsed = parseRateLimitHeaders({
      'x-rate-limit-rules': 'Ip,Account',
      'x-rate-limit-account': '3:5:60',
    })
    expect(Object.keys(parsed?.rules ?? {})).toEqual(['account'])
  })

  test('parses rules without a policy header', () => {
    const parsed = parseRateLimitHeaders({
      'x-rate-limit-rules': 'Ip',
      'x-rate-limit-ip': '5:10:60',
    })
    expect(parsed).toEqual({
      rules: { ip: { limits: [{ hits: 5, periodS: 10, restrictS: 60 }] } },
    })
    expect(parsed).not.toHaveProperty('policy')
  })
})

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-12-03T12:00:00Z')

  test('parses Retry-After seconds and HTTP-date', () => {
    expect(parseRetryAfter('5', now)).toBe(5000)
    expect(parseRetryAfter('0', now)).toBe(0)
    expect(parseRetryAfter(new Date(now + 7000).toUTCString(), now)).toBe(7000)
  })

  test('an HTTP-date in the past gives 0', () => {
    expect(parseRetryAfter(new Date(now - 7000).toUTCString(), now)).toBe(0)
  })

  test('an unparsable or missing value gives undefined', () => {
    expect(parseRetryAfter('soon', now)).toBeUndefined()
    expect(parseRetryAfter('-3', now)).toBeUndefined()
    expect(parseRetryAfter('1.5', now)).toBeUndefined()
    expect(parseRetryAfter(undefined, now)).toBeUndefined()
  })
})

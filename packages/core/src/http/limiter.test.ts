import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RateLimitWaitError } from './errors.ts'
import { createLimiter, MAX_BLOCK_MS } from './limiter.ts'
import type { SourceSettings } from './sources.ts'

const sources: Record<string, SourceSettings> = {
  ninja: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  ggg: { rules: [{ hits: 1, periodS: 5, restrictS: 0 }] },
  trade2: { rules: [{ hits: 1, periodS: 5, restrictS: 0 }] },
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
})

afterEach(() => {
  vi.useRealTimers()
})

function limiter() {
  return createLimiter({ sources })
}

function waitError(fn: () => unknown): RateLimitWaitError {
  try {
    fn()
  } catch (error) {
    if (error instanceof RateLimitWaitError) return error
    throw error
  }
  throw new Error('expected a RateLimitWaitError')
}

function policyHeaders(
  policy: string,
  limits: string,
  state?: string,
): Record<string, string> {
  return {
    'x-rate-limit-policy': policy,
    'x-rate-limit-rules': 'Ip',
    'x-rate-limit-ip': limits,
    ...(state === undefined ? {} : { 'x-rate-limit-ip-state': state }),
  }
}

describe('static rules', () => {
  test('spaces requests by the static rule when no headers arrive (poe-ninja 1:2:0)', () => {
    const l = limiter()
    const delays = [1, 2, 3].map(
      () => l.reserve('ninja', 'default', 30000).delayMs,
    )
    expect(delays).toEqual([0, 2000, 4000])
  })

  test("endpoint does not split a headerless source's limit", () => {
    const l = limiter()
    const delays = ['a', 'b', 'c'].map(
      endpoint => l.reserve('ninja', endpoint, 30000).delayMs,
    )
    expect(delays).toEqual([0, 2000, 4000])
  })

  test('throws for an unknown source', () => {
    expect(() => limiter().reserve('nope', 'default', 1000)).toThrow(
      /unknown HTTP source: nope/,
    )
  })
})

describe('wait budget', () => {
  test("a queued caller's estimate includes the callers ahead", () => {
    const l = limiter()
    expect(l.reserve('ninja', 'default', 3000).delayMs).toBe(0)
    expect(l.reserve('ninja', 'default', 3000).delayMs).toBe(2000)
    const error = waitError(() => l.reserve('ninja', 'default', 3000))
    expect(error.neededMs).toBe(4000)
    expect(error.source).toBe('ninja')
  })

  test('rejects without reserving a slot', () => {
    const l = limiter()
    l.reserve('ninja', 'default', 3000)
    l.reserve('ninja', 'default', 3000)
    waitError(() => l.reserve('ninja', 'default', 3000))
    expect(l.reserve('ninja', 'default', 30000).delayMs).toBe(4000)
  })

  test("the error reports the call's max wait when given", () => {
    const l = limiter()
    l.reserve('ninja', 'default', 3000)
    const error = waitError(() => l.reserve('ninja', 'default', 500, 30000))
    expect(error).toMatchObject({ neededMs: 2000, maxWaitMs: 30000 })
  })
})

describe('header rules', () => {
  test('switches to the policy key after X-Rate-Limit-Policy and keeps history', () => {
    const l = limiter()
    l.reserve('ggg', 'default', 30000)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '3:10:60'),
      nowMs: 0,
    })
    expect(l.keyFor('ggg', 'default')).toBe('ggg:P')
    expect(l.keyFor('ggg', 'other')).toBe('ggg')
    const snap = l.snapshot('ggg:P')
    expect(snap?.policy).toBe('P')
    expect(snap?.hits).toEqual([0])
    expect(snap?.windows).toEqual([{ hits: 2, periodMs: 11000 }])
    const r = l.reserve('ggg', 'default', 30000)
    expect(r).toMatchObject({ key: 'ggg:P', policy: 'P', delayMs: 0 })
    expect(l.reserve('ggg', 'default', 30000).delayMs).toBe(11000)
  })

  test('applies the 1-hit margin to header rules', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '1:10:60'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.windows).toEqual([{ hits: 1, periodMs: 11000 }])
  })

  test('pads header periods by 1 s and leaves static rules unpadded', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '5:10:60'),
      nowMs: 0,
    })
    const delays = [1, 2, 3, 4, 5].map(
      () => l.reserve('ggg', 'default', 30000).delayMs,
    )
    expect(delays).toEqual([0, 0, 0, 0, 11000])
  })

  test('rebuilds windows when the rules change', () => {
    const l = limiter()
    const observe = (limits: string) => {
      l.observe('ggg', 'default', {
        status: 200,
        headers: policyHeaders('P', limits),
        nowMs: Date.now(),
      })
    }
    observe('5:10:60')
    for (let i = 0; i < 3; i++) l.reserve('ggg', 'default', 30000)
    vi.setSystemTime(1000)
    observe('3:10:60')
    expect(l.reserve('ggg', 'default', 30000).delayMs).toBe(10000)
  })

  test("raises the local count to the server's State", () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '10:10:60'),
      nowMs: 0,
    })
    l.reserve('ggg', 'default', 30000)
    l.reserve('ggg', 'default', 30000)
    vi.setSystemTime(500)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '10:10:60', '4:10:0'),
      nowMs: 500,
    })
    expect(l.snapshot('ggg:P')?.hits).toEqual([0, 0, 500, 500])
  })

  test('State padding counts past hits only, not future reservations', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '3:10:60'),
      nowMs: 0,
    })
    l.reserve('ggg', 'default', 30000)
    l.reserve('ggg', 'default', 30000)
    expect(l.reserve('ggg', 'default', 30000).delayMs).toBe(11000)
    vi.setSystemTime(500)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '3:10:60', '3:10:0'),
      nowMs: 500,
    })
    expect(l.snapshot('ggg:P')?.hits).toEqual([0, 0, 500, 11000])
  })

  test('State lower than the local count leaves it alone', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '10:10:60'),
      nowMs: 0,
    })
    for (let i = 0; i < 3; i++) l.reserve('ggg', 'default', 30000)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '10:10:60', '1:10:0'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.hits).toHaveLength(3)
  })

  test('State padding invalidates a reservation, which re-plans on waking', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '2:10:60'),
      nowMs: 0,
    })
    l.reserve('ggg', 'default', 30000)
    const third = l.reserve('ggg', 'default', 30000)
    expect(third.delayMs).toBe(11000)
    vi.setSystemTime(5000)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '2:10:60', '2:10:0'),
      nowMs: 5000,
    })
    vi.setSystemTime(11000)
    expect(l.stillValid(third)).toBe(false)
    l.release(third)
    expect(l.reserve('ggg', 'default', 30000).delayMs).toBe(5000)
  })

  test('caps State padding at the rule size', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '5:10:60', '999999999:10:0'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.hits).toHaveLength(5)
  })

  test('blocks for the active restriction in State without a 429', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '5:10:60', '0:10:30'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.blockedUntil).toBe(30000)
    expect(l.reserve('ggg', 'default', 60000).delayMs).toBe(30000)
  })

  test('two policies on one source keep separate windows and blocks', () => {
    const l = limiter()
    l.observe('trade2', 'search', {
      status: 429,
      headers: { ...policyHeaders('S', '5:10:60'), 'retry-after': '20' },
      nowMs: 0,
    })
    l.observe('trade2', 'fetch', {
      status: 200,
      headers: policyHeaders('F', '12:4:10'),
      nowMs: 0,
    })
    expect(l.reserve('trade2', 'search', 60000).delayMs).toBe(20000)
    expect(l.reserve('trade2', 'fetch', 60000).delayMs).toBe(0)
  })

  test('prunes history to the longest period and the 6 h tuple decides', () => {
    const l = limiter()
    l.observe('trade2', 'search', {
      status: 200,
      headers: policyHeaders('S', '600:21600:3600'),
      nowMs: 0,
    })
    for (let i = 0; i < 700; i++) {
      vi.setSystemTime(i * 36000)
      l.reserve('trade2', 'search', Number.MAX_SAFE_INTEGER)
    }
    const now = 700 * 36000
    vi.setSystemTime(now)
    const r = l.reserve('trade2', 'search', Number.MAX_SAFE_INTEGER)
    const hits = l.snapshot('trade2:S')?.hits ?? []
    expect(hits.length).toBeLessThan(700)
    expect(hits.every(t => t > now - 21601000)).toBe(true)
    expect(r.delayMs).toBeGreaterThan(0)
    expect(hits).toContain(now + r.delayMs - 21601000)
  })
})

describe('429 and blocks', () => {
  test('429 with Retry-After 5 blocks 5 s', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 429,
      headers: { 'retry-after': '5' },
      nowMs: 0,
    })
    expect(l.snapshot('ggg')?.blockedUntil).toBe(5000)
  })

  test('429 without Retry-After blocks the policy 60 s', () => {
    const l = limiter()
    l.observe('ggg', 'default', { status: 429, headers: {}, nowMs: 0 })
    expect(l.snapshot('ggg')?.blockedUntil).toBe(60000)
  })

  test('the longer of Retry-After and the State restriction wins', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 429,
      headers: {
        ...policyHeaders('P', '5:10:60', '6:10:20'),
        'retry-after': '5',
      },
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.blockedUntil).toBe(20000)
  })

  test('caps a block at 24 h', () => {
    const l = limiter()
    l.observe('ggg', 'default', {
      status: 429,
      headers: { 'retry-after': '99999999999999999999' },
      nowMs: 0,
    })
    l.observe('ninja', 'default', {
      status: 200,
      headers: policyHeaders('P', '5:10:60', '0:10:999999999999'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg')?.blockedUntil).toBe(MAX_BLOCK_MS)
    expect(l.snapshot('ninja:P')?.blockedUntil).toBe(MAX_BLOCK_MS)
  })

  test('a block longer than the budget throws at once', () => {
    const l = limiter()
    l.observe('ggg', 'default', { status: 429, headers: {}, nowMs: 0 })
    const error = waitError(() => l.reserve('ggg', 'default', 30000))
    expect(error.neededMs).toBe(60000)
  })

  test('a caller woken into a new block re-plans within its budget', () => {
    const l = limiter()
    l.reserve('ninja', 'default', 30000)
    const second = l.reserve('ninja', 'default', 30000)
    expect(second.delayMs).toBe(2000)
    vi.setSystemTime(1000)
    l.observe('ninja', 'default', {
      status: 429,
      headers: { 'retry-after': '5' },
      nowMs: 1000,
    })
    vi.setSystemTime(2000)
    expect(l.stillValid(second)).toBe(false)
    l.release(second)
    expect(l.reserve('ninja', 'default', 28000).delayMs).toBe(4000)
    expect(() => l.reserve('ninja', 'default', 1000)).toThrow(
      RateLimitWaitError,
    )
  })

  test('a released slot goes to nobody who arrives later (arrival order)', () => {
    const l = limiter()
    l.reserve('ninja', 'default', 30000)
    const b = l.reserve('ninja', 'default', 30000)
    expect(l.reserve('ninja', 'default', 30000).delayMs).toBe(4000)
    l.release(b)
    expect(l.reserve('ninja', 'default', 30000).delayMs).toBe(6000)
  })

  test('release removes the hit from the policy key it was copied into', () => {
    const l = limiter()
    l.reserve('ggg', 'default', 30000)
    const b = l.reserve('ggg', 'default', 30000)
    l.observe('ggg', 'default', {
      status: 200,
      headers: policyHeaders('P', '5:10:60'),
      nowMs: 0,
    })
    expect(l.snapshot('ggg:P')?.hits).toEqual([0, 5000])
    l.release(b)
    expect(l.snapshot('ggg:P')?.hits).toEqual([0])
    expect(l.snapshot('ggg')?.hits).toEqual([0])
  })

  test('a woken caller keeps its slot and does not count its own hit', () => {
    const l = limiter()
    l.reserve('ninja', 'default', 30000)
    const second = l.reserve('ninja', 'default', 30000)
    vi.setSystemTime(2000)
    expect(l.stillValid(second)).toBe(true)
    expect(l.snapshot('ninja')?.hits).toEqual([0, 2000])
  })
})

import {
  cacheTtlMs,
  createHttpClient,
  createLogger,
  defaultSources,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { describe, expect, expectTypeOf, test } from 'vitest'
import { z } from 'zod'
import { defineEndpoint, defineSource, sourceSettings } from './define.ts'

const RULES = [{ hits: 1, periodS: 2, restrictS: 0 }]
const ORIGIN = 'https://d.test'

function endpoint(cacheTtlMs?: number) {
  return defineEndpoint({
    params: z.object({}),
    url: () => `${ORIGIN}/x`,
    response: z.unknown(),
    ...(cacheTtlMs === undefined ? {} : { cacheTtlMs }),
  })
}

function adapter<const N extends string>(name: N) {
  return defineSource({
    name,
    origin: ORIGIN,
    rateLimit: { rules: RULES },
    cacheTtlMs: 300_000,
    endpoints: { x: endpoint() },
  })
}

describe('sourceSettings', () => {
  test('sourceSettings turns an adapter into the client’s source settings', () => {
    const settings = sourceSettings([adapter('a')])
    expect(settings).toEqual({
      a: { origin: ORIGIN, rules: RULES, cacheTtlMs: 300_000 },
    })
    expect(Object.keys(settings.a).sort()).toEqual([
      'cacheTtlMs',
      'origin',
      'rules',
    ])
  })

  test('an endpoint TTL becomes an endpointCacheTtlMs entry, 0 included', () => {
    const source = defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit: { rules: RULES },
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint(3_600_000), y: endpoint(0), z: endpoint() },
    })
    const settings = sourceSettings([source]).a
    expect(settings.endpointCacheTtlMs).toEqual({ x: 3_600_000, y: 0 })
    expect(cacheTtlMs(settings, 'x')).toBe(3_600_000)
    expect(cacheTtlMs(settings, 'y')).toBeUndefined()
    expect(cacheTtlMs(settings, 'z')).toBe(300_000)
  })

  test('a rate-limit maxWaitMs is passed on', () => {
    const source = defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit: { rules: RULES, maxWaitMs: 2000 },
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint() },
    })
    expect(sourceSettings([source]).a.maxWaitMs).toBe(2000)
  })

  test('a source TTL of 0 means not cached', () => {
    const source = defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit: { rules: RULES },
      cacheTtlMs: 0,
      endpoints: { x: endpoint() },
    })
    const settings = sourceSettings([source]).a
    expect(settings.cacheTtlMs).toBe(0)
    expect(cacheTtlMs(settings, 'x')).toBeUndefined()
  })

  test('two adapters with one name throw', () => {
    expect(() =>
      sourceSettings([adapter('a'), adapter('b'), adapter('a')]),
    ).toThrow(/two source adapters are named a$/)
  })

  test.each([
    ['no rule', { rules: [] }, 'a: rateLimit needs at least one rule'],
    [
      'a rule with 0 hits',
      { rules: [{ hits: 0, periodS: 2, restrictS: 0 }] },
      'a: a rate-limit rule needs hits and periodS of 1 or more',
    ],
    [
      'a rule with a period of 0',
      { rules: [{ hits: 1, periodS: 0, restrictS: 0 }] },
      'a: a rate-limit rule needs hits and periodS of 1 or more',
    ],
    [
      'a rule with one and a half hits',
      { rules: [{ hits: 1.5, periodS: 2, restrictS: 0 }] },
      'a: a rate-limit rule needs hits and periodS of 1 or more',
    ],
    [
      'a rule with a period of one and a half',
      { rules: [{ hits: 1, periodS: 1.5, restrictS: 0 }] },
      'a: a rate-limit rule needs hits and periodS of 1 or more',
    ],
    [
      'a bad rule after a good one',
      { rules: [...RULES, { hits: 0, periodS: 2, restrictS: 0 }] },
      'a: a rate-limit rule needs hits and periodS of 1 or more',
    ],
    [
      'a bad restriction after a good rule',
      { rules: [...RULES, { hits: 1, periodS: 2, restrictS: -1 }] },
      'a: a rate-limit rule needs restrictS of 0 or more',
    ],
    [
      'a restriction that is not a number',
      { rules: [{ hits: 1, periodS: 2, restrictS: Number.NaN }] },
      'a: a rate-limit rule needs restrictS of 0 or more',
    ],
    [
      'an infinite restriction',
      { rules: [{ hits: 1, periodS: 2, restrictS: Number.POSITIVE_INFINITY }] },
      'a: a rate-limit rule needs restrictS of 0 or more',
    ],
    [
      'a maxWaitMs that is not a number',
      { rules: RULES, maxWaitMs: Number.NaN },
      'a: maxWaitMs must be 0 or more',
    ],
    [
      'an infinite maxWaitMs',
      { rules: RULES, maxWaitMs: Number.POSITIVE_INFINITY },
      'a: maxWaitMs must be 0 or more',
    ],
    [
      'a negative restriction',
      { rules: [{ hits: 1, periodS: 2, restrictS: -1 }] },
      'a: a rate-limit rule needs restrictS of 0 or more',
    ],
    [
      'a negative maxWaitMs',
      { rules: RULES, maxWaitMs: -1 },
      'a: maxWaitMs must be 0 or more',
    ],
  ])('%s is refused', (_name, rateLimit, message) => {
    const source = defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit,
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint() },
    })
    expect(() => sourceSettings([source])).toThrow(new Error(message))
  })

  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'a TTL of %s is refused on the source and on an endpoint',
    ttl => {
      const onSource = defineSource({
        name: 'a',
        origin: ORIGIN,
        rateLimit: { rules: RULES },
        cacheTtlMs: ttl,
        endpoints: { x: endpoint() },
      })
      expect(() => sourceSettings([onSource])).toThrow(
        new Error('a: cacheTtlMs must be 0 or more'),
      )
      const onEndpoint = defineSource({
        name: 'a',
        origin: ORIGIN,
        rateLimit: { rules: RULES },
        cacheTtlMs: 300_000,
        endpoints: { x: endpoint(ttl) },
      })
      expect(() => sourceSettings([onEndpoint])).toThrow(
        new Error('a x: cacheTtlMs must be 0 or more'),
      )
    },
  )

  test('a POST endpoint adds no endpoint TTL', () => {
    const source = defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit: { rules: RULES },
      cacheTtlMs: 300_000,
      endpoints: {
        x: endpoint(3_600_000),
        search: defineEndpoint({
          method: 'POST',
          params: z.object({ q: z.string() }),
          url: () => `${ORIGIN}/search`,
          body: params => ({ query: params.q }),
          response: z.unknown(),
        }),
      },
    })
    expect(sourceSettings([source]).a.endpointCacheTtlMs).toEqual({
      x: 3_600_000,
    })
  })

  function withOrigin(origin: unknown) {
    return { ...adapter('a'), origin: origin as string }
  }

  test.each([
    'https://poe.ninja',
    'http://127.0.0.1:8080',
    'http://localhost:3000',
  ])("an adapter's origin %s is copied into its settings", origin => {
    expect(sourceSettings([withOrigin(origin)]).a.origin).toBe(origin)
  })

  test.each([
    ['a trailing slash', 'https://poe.ninja/'],
    ['a path', 'https://poe.ninja/poe2'],
    ['a query', 'https://poe.ninja?x'],
    ['a fragment', 'https://poe.ninja#x'],
    ['plain http', 'http://poe.ninja'],
    ['upper case', 'https://POE.ninja'],
    ['the default port written out', 'https://poe.ninja:443'],
    ['userinfo', 'https://user:tok-pw@poe.ninja'],
    ['a bare host', 'poe.ninja'],
    ['an empty string', ''],
    ['no scheme', '//poe.ninja'],
    ['no host', 'https://'],
    ['a file URL', 'file:///etc'],
    ['no origin at all', undefined],
    ['a URL object', new URL('https://poe.ninja')],
  ])('an origin with %s is refused', (_name, origin) => {
    const error = (() => {
      try {
        sourceSettings([withOrigin(origin)])
      } catch (caught) {
        return caught
      }
      return undefined
    })()
    expect(error).toEqual(
      new Error('a: origin must be an origin such as https://example.com'),
    )
    expect(JSON.stringify([(error as Error).stack, error])).not.toContain(
      'tok-pw',
    )
  })

  test('an adapter without an origin does not compile', () => {
    // @ts-expect-error an adapter needs an origin
    const source = defineSource({
      name: 'a',
      rateLimit: { rules: RULES },
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint() },
    })
    expect(() => sourceSettings([source])).toThrow(/origin must be an origin/)
  })

  test('no adapters give no settings', () => {
    expect(sourceSettings([])).toEqual({})
  })

  test('a client built from defaultSources plus sourceSettings accepts both names', async () => {
    const agent = new MockAgent()
    agent.disableNetConnect()
    for (const path of ['/demo', '/poe2db']) {
      agent.get(ORIGIN).intercept({ path, method: 'GET' }).reply(200, path)
    }
    const http = createHttpClient({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        capture().stream,
      ),
      sources: { ...defaultSources, ...sourceSettings([adapter('demo')]) },
      dispatcher: agent,
    })
    const demo = await http.getCached('demo', `${ORIGIN}/demo`)
    const poe2db = await http.getCached('poe2db', `${ORIGIN}/poe2db`)
    expect(demo.body.toString()).toBe('/demo')
    expect(poe2db.body.toString()).toBe('/poe2db')
    await agent.close()
  })
})

describe('sourceSettings: retryOn429', () => {
  const withRateLimit = (rateLimit: Record<string, unknown>) =>
    defineSource({
      name: 'a',
      origin: ORIGIN,
      rateLimit: { rules: RULES, ...rateLimit },
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint() },
    })

  test('D1–D3: retryOn429 is copied only as false', () => {
    expect(
      sourceSettings([withRateLimit({ retryOn429: false })]).a,
    ).toMatchObject({ retryOn429: false })
    expect(sourceSettings([withRateLimit({})]).a).not.toHaveProperty(
      'retryOn429',
    )
    expect(() => sourceSettings([withRateLimit({ retryOn429: true })])).toThrow(
      'a: retryOn429 can only be false',
    )
  })
})

describe('sourceSettings: sources that run only locally', () => {
  test('a trade2 adapter without localOnly is refused', () => {
    expect(() => sourceSettings([adapter('trade2')])).toThrow(
      'trade2: this source runs only from a local install, so it needs localOnly: true',
    )
  })

  test('a trade2 adapter with localOnly is accepted', () => {
    const settings = sourceSettings([{ ...adapter('trade2'), localOnly: true }])
    expect(settings.trade2.origin).toBe(ORIGIN)
  })

  test('another adapter needs no localOnly', () => {
    expect(() => sourceSettings([adapter('poe2scout')])).not.toThrow()
  })
})

describe('defineEndpoint', () => {
  test('returns the endpoint with typed url params', () => {
    const typed = defineEndpoint({
      params: z.object({ q: z.string() }),
      url: params => `${ORIGIN}/s?q=${params.q}`,
      response: z.unknown(),
    })
    expect(typed.url({ q: 'a' })).toBe(`${ORIGIN}/s?q=a`)

    const mistyped = defineEndpoint({
      params: z.object({ q: z.string() }),
      // @ts-expect-error the params schema has no key named nope
      url: params => String(params.nope),
      response: z.unknown(),
    })
    expect(mistyped.url({ q: 'a' })).toBe('undefined')
  })
})

describe('defineEndpoint: GET and POST', () => {
  const params = z.object({ q: z.string() })
  const url = () => `${ORIGIN}/search`
  const response = z.unknown()

  function typeCases() {
    // @ts-expect-error a POST endpoint needs a body
    defineEndpoint({ method: 'POST', params, url, response })
    // @ts-expect-error a POST endpoint is never cached
    defineEndpoint({
      method: 'POST',
      params,
      url,
      response,
      body: () => ({}),
      cacheTtlMs: 5,
    })
    // @ts-expect-error a GET endpoint has no body
    defineEndpoint({ params, url, response, body: () => ({}) })
    // @ts-expect-error a GET endpoint has no body
    defineEndpoint({ method: 'GET', params, url, response, body: () => ({}) })
    defineEndpoint({
      method: 'POST',
      params,
      url,
      response,
      // @ts-expect-error the params schema has no key named nope
      body: p => String(p.nope),
    })
    // @ts-expect-error PUT is not a method an endpoint can have
    defineEndpoint({ method: 'PUT', params, url, response })
  }

  test('a POST without a body, a cached POST and a GET with a body do not compile', () => {
    expectTypeOf(typeCases).toBeFunction()
  })

  test('a POST endpoint gets its parsed params in body()', () => {
    const search = defineEndpoint({
      method: 'POST',
      params,
      url,
      response,
      body: p => ({ query: p.q }),
    })
    expect(search.method).toBe('POST')
    expect(search.body?.({ q: 'x' })).toEqual({ query: 'x' })
  })
})

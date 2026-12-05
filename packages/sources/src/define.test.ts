import {
  cacheTtlMs,
  createHttpClient,
  createLogger,
  defaultSources,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { describe, expect, test } from 'vitest'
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
    rateLimit: { rules: RULES },
    cacheTtlMs: 300_000,
    endpoints: { x: endpoint() },
  })
}

describe('sourceSettings', () => {
  test('sourceSettings turns an adapter into the client’s source settings', () => {
    const settings = sourceSettings([adapter('a')])
    expect(settings).toEqual({ a: { rules: RULES, cacheTtlMs: 300_000 } })
    expect(Object.keys(settings.a).sort()).toEqual(['cacheTtlMs', 'rules'])
  })

  test('an endpoint TTL becomes an endpointCacheTtlMs entry, 0 included', () => {
    const source = defineSource({
      name: 'a',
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
      rateLimit: { rules: RULES, maxWaitMs: 2000 },
      cacheTtlMs: 300_000,
      endpoints: { x: endpoint() },
    })
    expect(sourceSettings([source]).a.maxWaitMs).toBe(2000)
  })

  test('a source TTL of 0 means not cached', () => {
    const source = defineSource({
      name: 'a',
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
        rateLimit: { rules: RULES },
        cacheTtlMs: ttl,
        endpoints: { x: endpoint() },
      })
      expect(() => sourceSettings([onSource])).toThrow(
        new Error('a: cacheTtlMs must be 0 or more'),
      )
      const onEndpoint = defineSource({
        name: 'a',
        rateLimit: { rules: RULES },
        cacheTtlMs: 300_000,
        endpoints: { x: endpoint(ttl) },
      })
      expect(() => sourceSettings([onEndpoint])).toThrow(
        new Error('a x: cacheTtlMs must be 0 or more'),
      )
    },
  )

  test('no adapters give no settings', () => {
    expect(sourceSettings([])).toEqual({})
  })

  test('a client built from defaultSources plus sourceSettings accepts both names', async () => {
    const agent = new MockAgent()
    agent.disableNetConnect()
    for (const path of ['/demo', '/ggg']) {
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
    const ggg = await http.getCached('ggg', `${ORIGIN}/ggg`)
    expect(demo.body.toString()).toBe('/demo')
    expect(ggg.body.toString()).toBe('/ggg')
    await agent.close()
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

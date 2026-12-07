import { createHttpClient, createLogger, type HttpClient } from '@poe2/core'
import { MockAgent } from 'undici'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { sourceSettings } from './define.ts'
import { SourceSchemaError } from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import { rawRegistry } from './raw-datasets.ts'
import { createSources } from './sources.ts'
import { trade2Data, trade2DataDatasets } from './trade2-data.ts'

const { stats, items, static: staticData, filters } = trade2Data.endpoints

const statEntry = { id: 'explicit.stat_1', text: '+# to Strength', type: 'x' }

describe('trade2-data settings', () => {
  test('S1: one request per 5 seconds, never cached', () => {
    const settings = sourceSettings([trade2Data])['trade2-data']
    expect(settings).toEqual({
      origin: 'https://www.pathofexile.com',
      rules: [{ hits: 1, periodS: 5, restrictS: 0 }],
      cacheTtlMs: 0,
    })
    expect(settings).not.toHaveProperty('endpointCacheTtlMs')
  })

  test('S2: it is not local only, so a hosted process may fetch it', async () => {
    expect(trade2Data.localOnly).toBeUndefined()
    const getCached = vi.fn().mockResolvedValue({
      statusCode: 200,
      headers: {},
      body: Buffer.from('{}'),
      fetchedAt: new Date(),
      cache: 'bypass',
    })
    const http = {
      getCached,
      request: getCached,
    } as unknown as SourceHttp<'trade2-data'>
    const sources = createSources(http, { hosted: true })
    await sources.fetchRaw(trade2Data, 'stats', {})
    expect(getCached).toHaveBeenCalled()
  })

  test('S3: trade2-data has the stats, items, static and filters endpoints, each inside the origin', () => {
    expect(Object.keys(trade2Data.endpoints)).toEqual([...trade2DataDatasets])
    for (const name of trade2DataDatasets) {
      const url = trade2Data.endpoints[name].url({})
      expect(url).toBe(`https://www.pathofexile.com/api/trade2/data/${name}`)
      expect(new URL(url).origin).toBe(trade2Data.origin)
    }
  })

  test('S4: trade2 and trade2-data share an origin with unique names', () => {
    expect(() => sourceSettings(adapters)).not.toThrow()
    const names = adapters.map(adapter => adapter.name)
    expect(names).toContain('trade2-data')
    expect(new Set(names).size).toBe(names.length)
  })

  test('S5: the raw store accepts the four datasets', () => {
    for (const name of trade2DataDatasets) {
      expect(() => {
        rawRegistry.check('trade2-data', name)
      }).not.toThrow()
    }
  })
})

describe('trade2-data schemas', () => {
  const ok = (
    endpoint: { response: { safeParse(v: unknown): { success: boolean } } },
    body: unknown,
  ) => endpoint.response.safeParse(body).success

  test('Z1: a stats body with one group and one entry', () => {
    const body = { result: [{ id: 'explicit', entries: [statEntry] }] }
    expect(ok(stats, body)).toBe(true)
  })

  test.each([
    ['stats', stats],
    ['items', items],
    ['static', staticData],
    ['filters', filters],
  ])('Z2: an empty result fails for %s', (_name, endpoint) => {
    expect(ok(endpoint, { result: [] })).toBe(false)
  })

  test('Z3: groups that are all empty fail with "no entries"', () => {
    const body = {
      result: [
        { id: 'a', entries: [] },
        { id: 'b', entries: [] },
      ],
    }
    const result = stats.response.safeParse(body)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain('no entries')
  })

  test('Z4: one empty group is fine when another has entries', () => {
    const body = {
      result: [
        { id: 'Currency', entries: [{ id: 'a', text: 'A', image: '/a.png' }] },
        { id: 'Misc', label: null, entries: [] },
      ],
    }
    expect(ok(staticData, body)).toBe(true)
  })

  test('Z5: a stats entry without text fails at its path', () => {
    const body = { result: [{ id: 'g', entries: [{ id: 'a', type: 'x' }] }] }
    const result = stats.response.safeParse(body)
    expect(result.error?.issues[0]?.path).toEqual([
      'result',
      0,
      'entries',
      0,
      'text',
    ])
  })

  test('Z6: unknown entry fields are kept', () => {
    const entry = { ...statEntry, option: { options: [] } }
    const result = stats.response.safeParse({
      result: [{ id: 'g', entries: [entry] }],
    })
    expect(result.data?.result[0]?.entries[0]).toMatchObject({ option: {} })
  })

  test('Z7: an item type must not be empty', () => {
    const body = (type: string) => ({
      result: [{ id: 'g', entries: [{ type }] }],
    })
    expect(ok(items, body(''))).toBe(false)
    expect(ok(items, body('Crimson Amulet'))).toBe(true)
  })

  test('Z8: a unique item keeps every field', () => {
    const entry = {
      type: 'Furtive Wraps',
      text: 'Hand of Wisdom and Action Furtive Wraps',
      name: 'Hand of Wisdom and Action',
      disc: 'legacy',
      flags: { unique: true },
    }
    const result = items.response.safeParse({
      result: [{ id: 'g', entries: [entry] }],
    })
    expect(result.data?.result[0]?.entries[0]).toEqual(entry)
  })

  test('Z9: a static separator has empty text and no image', () => {
    const body = { result: [{ id: 'g', entries: [{ id: 'sep', text: '' }] }] }
    expect(ok(staticData, body)).toBe(true)
  })

  test('Z10: a static entry needs an id', () => {
    const body = { result: [{ id: 'g', entries: [{ id: '', text: 'x' }] }] }
    expect(ok(staticData, body)).toBe(false)
  })

  test('Z11: a filter needs neither title nor text', () => {
    const body = {
      result: [
        {
          id: 'status_filters',
          filters: [{ id: 'status', option: { options: [] } }],
        },
      ],
    }
    expect(ok(filters, body)).toBe(true)
  })

  test('Z12: a filters group needs its filters', () => {
    expect(ok(filters, { result: [{ id: 'status_filters' }] })).toBe(false)
  })
})

describe('trade2-data through the real client', () => {
  let agent: MockAgent
  let http: HttpClient<'trade2-data'>

  beforeEach(() => {
    agent = new MockAgent()
    agent.disableNetConnect()
    http = createHttpClient<'trade2-data'>({
      config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30_000 },
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      sources: sourceSettings([trade2Data]),
      dispatcher: agent,
    })
  })

  afterEach(async () => {
    await agent.close()
  })

  test('Z13: an error body is a SourceSchemaError', async () => {
    agent
      .get('https://www.pathofexile.com')
      .intercept({ path: '/api/trade2/data/stats', method: 'GET' })
      .reply(200, JSON.stringify({ error: { code: 1, message: 'nope' } }), {
        headers: { 'content-type': 'application/json' },
      })
    await expect(
      fetchSource(http, trade2Data, 'stats', {}),
    ).rejects.toBeInstanceOf(SourceSchemaError)
  })
})

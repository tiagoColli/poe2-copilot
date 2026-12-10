import {
  createHttpClient,
  createLogger,
  createMemoryHttpCacheStore,
} from '@poe2/core'
import { isDeniedHost, isForbiddenUrl } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { sourceSettings } from './define.ts'
import { SourceResponseError } from './errors.ts'
import type { SourceHttp } from './fetch.ts'
import { openrouter } from './openrouter.ts'
import { createSources } from './sources.ts'

const GENERATION = {
  created_at: '2026-12-08T20:04:53.878Z',
  model: 'anthropic/claude-haiku-5.5-20261007',
  external_user: 'spike-user',
  streamed: true,
  cancelled: true,
  latency: 1538,
  generation_time: 3544,
  tokens_prompt: 44,
  tokens_completion: 260,
  native_tokens_prompt: 74,
  native_tokens_completion: 260,
  native_tokens_reasoning: 160,
  native_tokens_cached: 0,
  finish_reason: null,
  usage: 0.0001374,
  id: 'gen-1796760293-ZvWbyDg051to480lfHPw',
  provider_responses: [{ provider_name: 'Anthropic', status: 499 }],
  total_cost: 0.0001374,
  provider_name: 'Anthropic',
  upstream_inference_cost: 0,
  new_field_from_openrouter: { nested: true },
}

const ORIGIN = 'https://openrouter.ai'
const agents: MockAgent[] = []

afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.close()
})

function realClient(handler: () => { status: number; body: unknown }) {
  const agent = new MockAgent()
  agent.disableNetConnect()
  agents.push(agent)
  const seen: Record<string, string | string[] | undefined>[] = []
  agent
    .get(ORIGIN)
    .intercept({ path: /^\/api\/v1\/generation/, method: 'GET' })
    .reply(opts => {
      seen.push(opts.headers as Record<string, string>)
      const { status, body } = handler()
      return { statusCode: status, data: JSON.stringify(body) }
    })
    .persist()
  const http = createHttpClient({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'silent', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources: sourceSettings([openrouter]),
    dispatcher: agent,
    cache: { store: createMemoryHttpCacheStore() },
  })
  return { sources: createSources(http), seen }
}

describe('the openrouter adapter', () => {
  test('is in the adapter list and its settings pass sourceSettings', () => {
    expect(adapters).toContain(openrouter)
    expect(sourceSettings([openrouter])).toHaveProperty('openrouter')
    expect(openrouter.rateLimit.rules).toEqual([
      { hits: 1, periodS: 1, restrictS: 0 },
    ])
  })

  test('the lookup URL is neither a forum URL nor on a denied host', () => {
    const url = openrouter.endpoints.generation.url({ id: 'gen-1' })
    expect(isForbiddenUrl(url)).toBe(false)
    expect(isDeniedHost(url)).toBe(false)
  })

  test('generation builds the lookup URL with the id encoded', () => {
    expect(openrouter.endpoints.generation.url({ id: 'gen-1/a b' })).toBe(
      `${ORIGIN}/api/v1/generation?id=gen-1%2Fa%20b`,
    )
  })

  test('the response schema accepts the real record and keeps unknown fields', () => {
    const parsed = openrouter.endpoints.generation.response.parse({
      data: GENERATION,
    }) as { data: Record<string, unknown> }
    expect(parsed.data.total_cost).toBe(0.0001374)
    expect(parsed.data.new_field_from_openrouter).toEqual({ nested: true })
  })

  test('the response schema accepts a record whose total_cost is null', () => {
    expect(
      openrouter.endpoints.generation.response.safeParse({
        data: { ...GENERATION, total_cost: null },
      }).success,
    ).toBe(true)
  })

  test('the response schema refuses a record with a text total_cost', () => {
    expect(
      openrouter.endpoints.generation.response.safeParse({
        data: { ...GENERATION, total_cost: 'free' },
      }).success,
    ).toBe(false)
  })

  test('fetch sends the init headers to the client', async () => {
    const getCached = vi.fn(() =>
      Promise.resolve({
        statusCode: 200,
        headers: {},
        body: Buffer.from(JSON.stringify({ data: GENERATION })),
        fetchedAt: new Date(0),
        cache: 'bypass' as const,
      }),
    )
    const http: SourceHttp<'openrouter'> = {
      getCached,
      request: () => Promise.reject(new Error('unused')),
    }
    await createSources(http).fetch(
      openrouter,
      'generation',
      { id: 'gen-1' },
      { headers: { authorization: 'Bearer k' } },
    )
    expect(getCached).toHaveBeenCalledWith(
      'openrouter',
      `${ORIGIN}/api/v1/generation?id=gen-1`,
      { endpoint: 'generation', headers: { authorization: 'Bearer k' } },
    )
  })

  test('fetchRaw sends the init headers too', async () => {
    const getCached = vi.fn(() =>
      Promise.resolve({
        statusCode: 200,
        headers: {},
        body: Buffer.from('{}'),
        fetchedAt: new Date(0),
        cache: 'bypass' as const,
      }),
    )
    const http: SourceHttp<'openrouter'> = {
      getCached,
      request: () => Promise.reject(new Error('unused')),
    }
    await createSources(http).fetchRaw(
      openrouter,
      'generation',
      { id: 'gen-1' },
      { headers: { authorization: 'Bearer k' } },
    )
    expect(getCached).toHaveBeenCalledWith('openrouter', expect.any(String), {
      endpoint: 'generation',
      headers: { authorization: 'Bearer k' },
    })
  })

  test('a call without init sends no headers key', async () => {
    const getCached = vi.fn(() =>
      Promise.resolve({
        statusCode: 200,
        headers: {},
        body: Buffer.from(JSON.stringify({ data: GENERATION })),
        fetchedAt: new Date(0),
        cache: 'bypass' as const,
      }),
    )
    await createSources({
      getCached,
      request: () => Promise.reject(new Error('unused')),
    }).fetch(openrouter, 'generation', {
      id: 'gen-1',
    })
    const calls = getCached.mock.calls as unknown[][]
    expect(calls[0]?.[2]).toEqual({ endpoint: 'generation' })
  })

  test('an authorised lookup is never served from the cache', async () => {
    const { sources, seen } = realClient(() => ({
      status: 200,
      body: { data: GENERATION },
    }))
    const headers = { authorization: 'Bearer sk-test' }
    for (let i = 0; i < 2; i += 1) {
      const result = await sources.fetch(
        openrouter,
        'generation',
        { id: 'gen-1' },
        { headers },
      )
      expect(result.cache).toBe('bypass')
    }
    expect(seen).toHaveLength(2)
    expect(seen[0]?.authorization).toBe('Bearer sk-test')
  })

  test('a 404 throws SourceResponseError with status 404 and is not retried', async () => {
    const { sources, seen } = realClient(() => ({
      status: 404,
      body: { error: { message: 'not found' } },
    }))
    const error = await sources
      .fetch(
        openrouter,
        'generation',
        { id: 'gen-1' },
        { headers: { authorization: 'Bearer sk-test' } },
      )
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SourceResponseError)
    expect((error as SourceResponseError).status).toBe(404)
    expect(seen).toHaveLength(1)
  })
})

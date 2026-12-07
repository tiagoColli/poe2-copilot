import {
  createHttpClient,
  createLogger,
  createMemoryHttpCacheStore,
  type HttpClient,
  type HttpResponse,
} from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { MockAgent } from 'undici'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
} from 'vitest'
import { z } from 'zod'
import type { SourceName } from './adapters.ts'
import { defineEndpoint, defineSource, sourceSettings } from './define.ts'
import { SourceRefusedError, SourceSchemaError } from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import { createSources, type Sources } from './sources.ts'

const ORIGIN = 'https://s.test'

const demo = defineSource({
  name: 'demo',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
  cacheTtlMs: 300_000,
  endpoints: {
    list: defineEndpoint({
      params: z.object({}),
      url: () => `${ORIGIN}/list`,
      response: z.array(z.object({ id: z.string() })),
    }),
    search: defineEndpoint({
      method: 'POST',
      params: z.object({ q: z.string() }),
      url: () => `${ORIGIN}/search`,
      body: params => ({ query: params.q }),
      response: z.object({ ids: z.array(z.string()) }),
    }),
  },
})

let agents: MockAgent[]
let dispatched: number

function reply(agent: MockAgent, body: unknown) {
  agent
    .get(ORIGIN)
    .intercept({ path: '/list', method: 'GET' })
    .reply(200, () => {
      dispatched += 1
      return JSON.stringify(body)
    })
}

function client<S extends string>(
  sources: Record<S, ReturnType<typeof sourceSettings>[string]>,
  body: unknown = [{ id: 'a' }],
): HttpClient<S> {
  const agent = new MockAgent()
  agent.disableNetConnect()
  agents.push(agent)
  reply(agent, body)
  return createHttpClient<S>({
    config: { HTTP_CONTACT: 'dev@example.com', HTTP_MAX_WAIT_MS: 30000 },
    logger: createLogger(
      { level: 'silent', nodeEnv: 'test', secrets: {} },
      capture().stream,
    ),
    sources,
    dispatcher: agent,
    cache: { store: createMemoryHttpCacheStore() },
  })
}

beforeEach(() => {
  agents = []
  dispatched = 0
})

afterEach(async () => {
  for (const agent of agents) await agent.close()
})

describe('createSources', () => {
  test('fetch returns what fetchSource returns', async () => {
    const bound = await createSources(client(sourceSettings([demo]))).fetch(
      demo,
      'list',
      {},
    )
    const direct = await fetchSource(
      client(sourceSettings([demo])),
      demo,
      'list',
      {},
    )
    expect(bound.data).toEqual([{ id: 'a' }])
    expect({ data: bound.data, cache: bound.cache }).toEqual({
      data: direct.data,
      cache: direct.cache,
    })
    expect(dispatched).toBe(2)
  })

  test('fetch passes the endpoint and the params on', async () => {
    const sent: { url: string; endpoint: string; body: string }[] = []
    const http: SourceHttp<'demo'> = {
      getCached: () => Promise.reject(new Error('not a GET')),
      request: (_source, url, init) => {
        sent.push({ url, endpoint: init.endpoint, body: init.body })
        return Promise.resolve({
          statusCode: 200,
          headers: {},
          fetchedAt: new Date(5),
          body: { bytes: () => Promise.resolve(Buffer.from('{"ids":["b"]}')) },
        } as unknown as HttpResponse)
      },
    }
    const result = await createSources(http).fetch(demo, 'search', { q: 'x' })
    expect(result.data).toEqual({ ids: ['b'] })
    expect(sent).toEqual([
      { url: `${ORIGIN}/search`, endpoint: 'search', body: '{"query":"x"}' },
    ])
  })

  test('a response that fails the schema throws the same SourceSchemaError', async () => {
    const failures = await Promise.all([
      createSources(client(sourceSettings([demo]), [{ id: 1 }]))
        .fetch(demo, 'list', {})
        .catch((error: unknown) => error),
      fetchSource(
        client(sourceSettings([demo]), [{ id: 1 }]),
        demo,
        'list',
        {},
      ).catch((error: unknown) => error),
    ])
    const [bound, direct] = failures.map(error => {
      if (!(error instanceof SourceSchemaError)) throw new Error('not drift')
      const { source, endpoint, url, issues, cache, message } = error
      return { source, endpoint, url, issues, cache, message }
    })
    expect(bound).toEqual(direct)
    expect(bound?.issues).toEqual([
      { path: [0, 'id'], message: expect.any(String) as string },
    ])
  })

  test('a second fetch inside the TTL is a hit on the client it was given', async () => {
    const sources = createSources(client(sourceSettings([demo])))
    const first = await sources.fetch(demo, 'list', {})
    const second = await sources.fetch(demo, 'list', {})
    expect([first.cache, second.cache]).toEqual(['miss', 'hit'])
    expect(dispatched).toBe(1)
  })
})

describe('createSources: localOnly on a hosted process', () => {
  const local = { ...demo, localOnly: true as const }

  test('a hosted process refuses a localOnly source before any request', async () => {
    const sources = createSources(client(sourceSettings([demo])), {
      hosted: true,
    })
    const error: unknown = await sources
      .fetch(local, 'list', {})
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(SourceRefusedError)
    expect(error).toMatchObject({ code: 'POE2_SOURCE_REFUSED' })
    expect(dispatched).toBe(0)
  })

  test('a hosted process refuses fetchRaw of a localOnly source before any request', async () => {
    const sources = createSources(client(sourceSettings([demo])), {
      hosted: true,
    })
    const error: unknown = await sources
      .fetchRaw(local, 'list', {})
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(SourceRefusedError)
    expect(dispatched).toBe(0)
  })

  test('a hosted process still fetches a source that is not localOnly', async () => {
    const sources = createSources(client(sourceSettings([demo])), {
      hosted: true,
    })
    const result = await sources.fetch(demo, 'list', {})
    expect(result.data).toEqual([{ id: 'a' }])
  })

  test('a local run fetches a localOnly source', async () => {
    const sources = createSources(client(sourceSettings([demo])))
    const result = await sources.fetch(local, 'list', {})
    expect(result.data).toEqual([{ id: 'a' }])
    expect(dispatched).toBe(1)
  })
})

describe('createSources: types', () => {
  async function typeCases(
    withoutDemo: HttpClient<'other'>,
    ofString: HttpClient<string>,
    sources: Sources<'demo'>,
  ) {
    // @ts-expect-error this client was built without the demo source
    await createSources(withoutDemo).fetch(demo, 'list', {})
    // @ts-expect-error demo has no endpoint named nope
    await sources.fetch(demo, 'nope', {})
    // @ts-expect-error the search endpoint takes a string q
    await sources.fetch(demo, 'search', { q: 1 })

    const found = await sources.fetch(demo, 'search', { q: 'x' })
    expectTypeOf(found.data.ids).toEqualTypeOf<string[]>()

    const named: Sources<SourceName> = createSources(ofString)
    return named
  }

  test('a client without the source, a wrong endpoint and wrong params do not compile', () => {
    expectTypeOf(typeCases).toBeFunction()
  })
})

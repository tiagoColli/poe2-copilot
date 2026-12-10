import {
  HttpAuthError,
  HttpNetworkError,
  HttpRequestError,
  HttpStatusError,
  RateLimitWaitError,
} from '@poe2/core'
import {
  defineEndpoint,
  defineSource,
  SourceResponseError,
  SourceSchemaError,
  type Sources,
} from '@poe2/sources'
import {
  createRegistry,
  defineTool,
  registry,
  requireDb,
  requireUser,
  ToolError,
  type ToolContext,
} from '@poe2/tools'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { createRuntime, type Runtime, type RuntimeOptions } from './runtime.ts'

/** A test source pinned to `origin`, the base URL of a local source server. */
export function testAdapter<const N extends string>(name: N, origin: string) {
  return defineSource({
    name,
    origin,
    rateLimit: { rules: [{ hits: 100, periodS: 1, restrictS: 0 }] },
    cacheTtlMs: 300_000,
    endpoints: {
      list: defineEndpoint({
        params: z.object({}),
        url: () => `${origin}/list`,
        response: z.array(z.object({ id: z.string() })),
      }),
      slow: defineEndpoint({
        params: z.object({}),
        url: () => `${origin}/slow`,
        response: z.array(z.object({ id: z.string() })),
      }),
      search: defineEndpoint({
        method: 'POST',
        params: z.object({ q: z.string() }),
        url: () => `${origin}/search`,
        body: params => ({ query: params.q }),
        response: z.object({ ids: z.array(z.string()) }),
      }),
    },
  })
}

export type TestOrigins = { demo: string; demo2?: string }

/** `demo` and `demo2`, each pinned to its origin. `demo2` defaults to `demo`'s. */
export function testAdapters({ demo, demo2 = demo }: TestOrigins) {
  return [testAdapter('demo', demo), testAdapter('demo2', demo2)] as const
}

/** The real runtime, over the test adapters instead of the real sources. */
export function testRuntime(
  options: RuntimeOptions,
  origins: TestOrigins,
): Runtime {
  return createRuntime({ ...options, adapters: testAdapters(origins) })
}

function testSources(ctx: ToolContext): Sources<'demo' | 'demo2'> {
  return ctx.sources
}

const fetchDemo = defineTool({
  output: z.unknown(),
  name: 'fetch-demo',
  description: 'Fetches the list endpoint of a test source.',
  input: z.object({
    base: z.string(),
    source: z.enum(['demo', 'demo2']).default('demo'),
    endpoint: z.enum(['list', 'slow']).default('list'),
  }),
  handler: async ({ base, source, endpoint }, ctx) => {
    const adapter = testAdapter(source, base)
    const { data, cache } = await testSources(ctx).fetch(adapter, endpoint, {})
    return { data, cache }
  },
})

const postDemo = defineTool({
  output: z.unknown(),
  name: 'post-demo',
  description: 'Calls the POST endpoint of a test source.',
  input: z.object({
    base: z.string(),
    source: z.enum(['demo', 'demo2']).default('demo'),
    q: z.string().default('x'),
  }),
  handler: async ({ base, source, q }, ctx) => {
    const adapter = testAdapter(source, base)
    const { data, cache } = await testSources(ctx).fetch(adapter, 'search', {
      q,
    })
    return { data, cache }
  },
})

const dbNow = defineTool({
  output: z.unknown(),
  name: 'db-now',
  description: 'Asks the database for its time.',
  input: z.object({}),
  handler: async (_input, ctx) => {
    const result = await requireDb(ctx).execute<{ now: string }>(
      sql`select now()::text as now`,
    )
    return { now: result.rows[0]?.now }
  },
})

const dbSleep = defineTool({
  output: z.unknown(),
  name: 'db-sleep',
  description: 'Runs one statement that sleeps in the database.',
  input: z.object({ seconds: z.number() }),
  handler: async ({ seconds }, ctx) => {
    await requireDb(ctx).execute(sql`select pg_sleep(${seconds})`)
    return { slept: seconds }
  },
})

const dbSetting = defineTool({
  output: z.unknown(),
  name: 'db-setting',
  description: 'Reads the statement timeout of its database connection.',
  input: z.object({}),
  handler: async (_input, ctx) => {
    const result = await requireDb(ctx).execute<{ statement_timeout: string }>(
      sql`show statement_timeout`,
    )
    return { statementTimeout: result.rows[0]?.statement_timeout }
  },
})

const whoami = defineTool({
  output: z.object({ id: z.string(), role: z.enum(['admin', 'member']) }),
  name: 'whoami',
  description: 'Answers the user the caller acts as.',
  input: z.object({}),
  handler: (_input, ctx) => requireUser(ctx),
})

const chatOnly = defineTool({
  output: z.null(),
  name: 'chat-only',
  description: 'A tool the chat offers and MCP does not.',
  input: z.object({}),
  offeredIn: ['chat'],
  handler: () => null,
})

export const SECRET_DETAIL = 'postgres://u:secret-detail-7@h/db'

const fails = defineTool({
  output: z.unknown(),
  name: 'fails',
  description: 'Throws a ToolError.',
  input: z.object({}),
  handler: () => {
    throw new ToolError('unknown item')
  },
})

const crashes = defineTool({
  output: z.unknown(),
  name: 'crashes',
  description: 'Throws an unexpected Error.',
  input: z.object({}),
  handler: () => {
    throw new Error(SECRET_DETAIL)
  },
})

const returns = defineTool({
  output: z.unknown(),
  name: 'returns',
  description: 'Returns the value named by kind.',
  input: z.object({
    kind: z.enum(['undefined', 'date', 'bigint', 'echo', 'array']),
  }),
  handler: ({ kind }, ctx) => {
    switch (kind) {
      case 'undefined':
        return undefined
      case 'date':
        return new Date('2026-01-02T03:04:05.000Z')
      case 'bigint':
        return 1n
      case 'echo':
        return { requestId: ctx.requestId }
      case 'array':
        return [1, 2]
    }
  },
})

export const SOURCE_TOKENS = ['tok-q-1', 'tok-p-2', 'tok-db-3', 'tok-i-4']
const TOKEN_URL = 'https://h.test/acct/tok-p-2/x?key=tok-q-1'
const sourceFields = { source: 'demo', endpoint: 'list', url: TOKEN_URL }

/** Each error is built with a token in its URL, its cause and its issues. */
export const SOURCE_FAILURES = {
  'rate-limit': {
    build: () => new RateLimitWaitError('demo', 'tok-p-2', 61_500, 30_000),
    message: 'demo is rate limited: try again in 62 s',
    code: 'POE2_RATE_LIMIT_WAIT',
  },
  status: {
    build: () => new HttpStatusError('demo', 503, 3, TOKEN_URL),
    message: 'demo answered HTTP 503',
    code: 'POE2_HTTP_STATUS',
  },
  auth: {
    build: () => new HttpAuthError('demo', 403, TOKEN_URL),
    message: 'demo refused the request (HTTP 403)',
    code: 'POE2_HTTP_AUTH',
  },
  response: {
    build: () => new SourceResponseError({ ...sourceFields, status: 404 }),
    message: 'demo answered HTTP 404 (list)',
    code: 'POE2_SOURCE_RESPONSE',
  },
  schema: {
    build: () =>
      new SourceSchemaError({
        ...sourceFields,
        fetchedAt: new Date(0),
        cache: 'miss',
        issues: [{ path: ['tok-i-4'], message: 'tok-i-4' }],
      }),
    message: 'demo changed its response format (list)',
    code: 'POE2_SOURCE_SCHEMA',
  },
  network: {
    build: () =>
      new HttpNetworkError('demo', 'ENOTFOUND', TOKEN_URL, new Error('x')),
    message: 'demo could not be reached',
    code: 'POE2_HTTP_NETWORK',
  },
} as const

export type SourceFailure = keyof typeof SOURCE_FAILURES

const NOT_MAPPED = {
  request: () => new HttpRequestError('nope', 'nope: unknown HTTP source'),
  params: () => new z.ZodError([]),
  error: () => new Error(SECRET_DETAIL),
}

function withCause(error: Error): Error {
  error.cause = new Error('postgres://u:tok-db-3@h/db')
  return error
}

const throwsSource = defineTool({
  output: z.unknown(),
  name: 'throws-source',
  description: 'Throws the source or client error named by kind.',
  input: z.object({
    kind: z.enum([
      'rate-limit',
      'status',
      'auth',
      'response',
      'schema',
      'network',
      'request',
      'params',
      'error',
    ]),
  }),
  handler: ({ kind }) => {
    throw withCause(
      kind in NOT_MAPPED
        ? NOT_MAPPED[kind as keyof typeof NOT_MAPPED]()
        : SOURCE_FAILURES[kind as SourceFailure].build(),
    )
  },
})

const catchesSource = defineTool({
  output: z.unknown(),
  name: 'catches-source',
  description: 'Catches a rate-limit error and throws its own ToolError.',
  input: z.object({}),
  handler: () => {
    try {
      throw SOURCE_FAILURES['rate-limit'].build()
    } catch (error) {
      if (error instanceof RateLimitWaitError) {
        throw new ToolError('try again in a minute')
      }
      throw error
    }
  },
})

export const testRegistry = createRegistry([
  ...registry.list(),
  fails,
  crashes,
  returns,
  fetchDemo,
  postDemo,
  dbNow,
  dbSleep,
  dbSetting,
  throwsSource,
  catchesSource,
  whoami,
])

/** The test tools plus one that only the chat offers. */
export const testChatRegistry = createRegistry([
  ...testRegistry.list(),
  chatOnly,
])

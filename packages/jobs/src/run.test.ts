import { setTimeout } from 'node:timers/promises'
import { createLogger, createRedactor, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import type { RunStore } from '@poe2/db'
import {
  createMemoryRunStore,
  type MemoryRunStore,
} from '@poe2/db/run-store-testing'
import type { Job as PgJob } from 'pg-boss'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SourceSchemaError } from '@poe2/sources'
import { z } from 'zod'
import {
  defineJob,
  FinalJobError,
  type JobContext,
  type JobRuntime,
} from './define.ts'
import { runJobOnce, wrap } from './run.ts'
import { testJobContext } from './test-context.ts'

let out: Capture
let logger: Logger
let store: MemoryRunStore
let runtime: JobRuntime
const { http, sources, db, rawStore } = testJobContext()

beforeEach(() => {
  store = createMemoryRunStore()
  runtime = {
    http,
    sources,
    db,
    rawStore,
    runStore: store,
    redactor: createRedactor({}),
  }
  out = capture()
  logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
})

function pgJob(overrides: Partial<PgJob<unknown>> = {}): PgJob<unknown> {
  return {
    id: 'job-1',
    name: 'probe',
    data: {},
    expireInSeconds: 900,
    heartbeatSeconds: null,
    retryCount: 0,
    signal: new AbortController().signal,
    ...overrides,
  }
}

function probe(handler: (data: { n: number }, ctx: JobContext) => unknown) {
  return defineJob({
    name: 'probe',
    description: 'probe',
    data: z.object({ n: z.number().default(1) }),
    handler,
  })
}

const runLines = () => out.lines().filter(line => line.msg === 'job run')
const errorLines = () => out.lines().filter(line => line.level === 50)

describe('wrap', () => {
  test('logs one job run line with jobId, durationMs and outcome completed', async () => {
    await wrap(
      probe(async () => {
        await setTimeout(20)
        return 'ok'
      }),
      logger,
      runtime,
    )([pgJob()])
    expect(runLines()).toEqual([
      expect.objectContaining({
        level: 30,
        job: 'probe',
        jobId: 'job-1',
        retryCount: 0,
        outcome: 'completed',
        durationMs: expect.any(Number) as number,
      }),
    ])
    const durationMs = Number(runLines()[0]?.durationMs)
    expect(durationMs).toBeGreaterThanOrEqual(15)
    expect(durationMs).toBeLessThan(1000)
    expect(durationMs * 1000).toBeCloseTo(Math.round(durationMs * 1000), 6)
    expect(errorLines()).toEqual([])
  })

  test('logs outcome failed plus the error, and rethrows for pg-boss to retry', async () => {
    const boom = new Error('boom')
    await expect(
      wrap(
        probe(() => {
          throw boom
        }),
        logger,
        runtime,
      )([pgJob()]),
    ).rejects.toMatchObject({ name: 'Error', message: 'boom' })
    expect(runLines()).toEqual([
      expect.objectContaining({ jobId: 'job-1', outcome: 'failed' }),
    ])
    expect(errorLines()).toEqual([
      expect.objectContaining({
        msg: 'job failed',
        jobId: 'job-1',
        err: expect.objectContaining({ message: 'boom' }) as unknown,
      }),
    ])
  })

  test('data that fails the schema fails the run without calling the handler', async () => {
    const handler = vi.fn()
    await expect(
      wrap(probe(handler), logger, runtime)([pgJob({ data: { n: 'x' } })]),
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(handler).not.toHaveBeenCalled()
    expect(runLines()).toEqual([expect.objectContaining({ outcome: 'failed' })])
  })

  test('never logs the data or the result', async () => {
    const secret = 'sk-result-4417'
    const seen: unknown[] = []
    await wrap(
      defineJob({
        name: 'probe',
        description: 'probe',
        data: z.object({ token: z.string() }),
        handler: data => {
          seen.push(data)
          return { apiKey: secret }
        },
      }),
      logger,
      runtime,
    )([pgJob({ data: { token: 'data-secret-93' } })])
    expect(seen).toEqual([{ token: 'data-secret-93' }])
    expect(out.text()).not.toContain(secret)
    expect(out.text()).not.toContain('data-secret-93')
    expect(runLines()[0]).not.toHaveProperty('data')
    expect(runLines()[0]).not.toHaveProperty('result')
  })

  test('never logs data that fails the schema', async () => {
    await expect(
      wrap(
        probe(() => 'ok'),
        logger,
        runtime,
      )([pgJob({ data: { n: 'data-secret-61' } })]),
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(errorLines()).toHaveLength(1)
    expect(out.text()).not.toContain('data-secret-61')
  })

  test('passes and logs the retry count', async () => {
    const seen: number[] = []
    await wrap(
      probe((_data, ctx) => seen.push(ctx.retryCount)),
      logger,
      runtime,
    )([pgJob({ retryCount: 2 })])
    expect(seen).toEqual([2])
    expect(runLines()[0]).toMatchObject({ retryCount: 2 })
  })

  test('a line the handler logs carries the jobId', async () => {
    await wrap(
      probe((_data, ctx) => {
        ctx.logger.info('inside')
      }),
      logger,
      runtime,
    )([pgJob({ id: 'job-77' })])
    expect(out.lines().find(line => line.msg === 'inside')).toMatchObject({
      job: 'probe',
      jobId: 'job-77',
    })
  })

  test('ctx carries the pg-boss job id and signal', async () => {
    const signal = new AbortController().signal
    let ctxSeen: JobContext | undefined
    await wrap(
      probe((_data, ctx) => (ctxSeen = ctx)),
      logger,
      runtime,
    )([pgJob({ id: 'job-9', signal })])
    expect(ctxSeen?.signal).toBe(signal)
    expect(ctxSeen?.jobId).toBe('job-9')
  })

  test('a scheduled job with data null is parsed as {}', async () => {
    const seen: unknown[] = []
    await wrap(
      probe(data => seen.push(data)),
      logger,
      runtime,
    )([pgJob({ data: null })])
    expect(seen).toEqual([{ n: 1 }])
    expect(runLines()).toEqual([
      expect.objectContaining({ outcome: 'completed' }),
    ])
  })
})

describe('wrap: the context a handler gets', () => {
  test('a handler receives the runner’s http, sources and db', async () => {
    const received: JobContext[] = []
    const signal = new AbortController().signal
    await wrap(
      probe((_data, ctx) => {
        received.push(ctx)
      }),
      logger,
      runtime,
    )([pgJob({ id: 'job-7', retryCount: 2, signal })])
    expect(received).toHaveLength(1)
    const [ctx] = received
    expect(ctx?.http).toBe(runtime.http)
    expect(ctx?.sources).toBe(runtime.sources)
    expect(ctx?.db).toBe(runtime.db)
    expect(ctx?.rawStore).toBe(runtime.rawStore)
    expect(ctx).toMatchObject({ jobId: 'job-7', retryCount: 2 })
    expect(ctx?.signal).toBe(signal)
    expect(Object.keys(ctx ?? {}).sort()).toEqual([
      'db',
      'http',
      'jobId',
      'logger',
      'model',
      'rawStore',
      'retryCount',
      'run',
      'send',
      'settings',
      'signal',
      'sources',
    ])
  })

  test('a handler gets the runtime’s model, bound to the system recorder', async () => {
    const mine: JobContext['model'] = {
      stream: vi.fn(),
      lookupGeneration: vi.fn(() => Promise.resolve({ found: false as const })),
      generate: vi.fn(() => Promise.resolve({ text: 'ok' } as never)),
    }
    let seen: JobContext['model'] | undefined
    await wrap(
      probe((_data, ctx) => {
        seen = ctx.model
      }),
      logger,
      { ...runtime, model: mine },
    )([pgJob()])
    expect(seen).toBe(mine)
  })

  test('without a model client, ctx.model refuses and names the key', async () => {
    let failure: unknown
    await wrap(
      probe(async (_data, ctx) => {
        failure = await ctx.model
          .generate({ purpose: 'summary', prompt: 'hi' })
          .catch((error: unknown) => error)
      }),
      logger,
      runtime,
    )([pgJob()])
    expect((failure as Error).message).toMatch(/OPENROUTER_API_KEY/)
    expect((failure as Error).name).toBe('ModelUnavailableError')
    expect(runLines().at(-1)).toMatchObject({ outcome: 'completed' })
  })

  test('a handler gets the runtime’s settings, or the defaults', async () => {
    const mine = {
      CHAT_SUMMARY_QUIET_MINUTES: 5,
      CHAT_SUMMARY_BATCH: 2,
      CHAT_RETENTION_DAYS: 7,
      CHAT_PURGE_GRACE_DAYS: 1,
      MEMORY_MAX_PROPOSALS: 5,
      MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
      MEMORY_MAX_ENTRIES: 20,
    }
    const seen: JobContext['settings'][] = []
    const handler = probe((_data, ctx) => {
      seen.push(ctx.settings)
    })
    await wrap(handler, logger, { ...runtime, settings: mine })([
      pgJob({ id: 'job-a' }),
    ])
    await wrap(handler, logger, runtime)([pgJob({ id: 'job-b' })])
    expect(seen).toEqual([
      mine,
      {
        CHAT_SUMMARY_QUIET_MINUTES: 30,
        CHAT_SUMMARY_BATCH: 10,
        CHAT_RETENTION_DAYS: 30,
        CHAT_PURGE_GRACE_DAYS: 14,
        MEMORY_MAX_PROPOSALS: 5,
        MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
        MEMORY_MAX_ENTRIES: 20,
      },
    ])
  })

  test('a handler gets the runtime’s send', async () => {
    const mine: JobContext['send'] = () => Promise.resolve('sent')
    let seen: JobContext['send'] | undefined
    await wrap(
      probe((_data, ctx) => {
        seen = ctx.send
      }),
      logger,
      { ...runtime, send: mine },
    )([pgJob()])
    expect(seen).toBe(mine)
  })

  test('with no queue in the runtime, send rejects this process has no job queue', async () => {
    let rejection: unknown
    const other = probe(() => undefined)
    await wrap(
      probe(async (_data, ctx) => {
        rejection = await ctx.send(other, {}).catch((error: unknown) => error)
      }),
      logger,
      runtime,
    )([pgJob()])
    expect(rejection).toEqual(new Error('this process has no job queue'))
  })

  test('runJobOnce has no queue either', async () => {
    let rejection: unknown
    const other = probe(() => undefined)
    await runJobOnce(
      probe(async (_data, ctx) => {
        rejection = await ctx.send(other, {}).catch((error: unknown) => error)
      }),
      runtime,
      { logger },
    )
    expect(rejection).toEqual(new Error('this process has no job queue'))
  })

  test('a handler gets the runtime’s raw store', async () => {
    const mine: JobContext['rawStore'] = {
      put: () => Promise.resolve('h'),
      get: () => Promise.resolve(Buffer.from('x')),
      sameAsLast: () => Promise.resolve(false),
      latest: () => Promise.resolve(undefined),
    }
    let seen: JobContext['rawStore'] | undefined
    await wrap(
      probe((_data, ctx) => {
        seen = ctx.rawStore
      }),
      logger,
      { ...runtime, rawStore: mine },
    )([pgJob()])
    expect(seen).toBe(mine)
  })

  test('a source error from a handler is rethrown with its name, code and redacted message only', async () => {
    const drift = new SourceSchemaError({
      source: 'demo',
      endpoint: 'list',
      url: 'https://h.test/list',
      fetchedAt: new Date(0),
      cache: 'miss',
      issues: [{ path: ['id'], message: 'expected string' }],
    })
    const failed: unknown = await wrap(
      probe(() => {
        throw drift
      }),
      logger,
      runtime,
    )([pgJob()]).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(Error)
    expect(failed).not.toBe(drift)
    expect(failed).toMatchObject({
      name: 'SourceSchemaError',
      message: drift.message,
    })
    expect(failed).not.toHaveProperty('issues')
    expect(failed).not.toHaveProperty('cause')
    expect(errorLines()).toEqual([
      expect.objectContaining({ msg: 'job failed', job: 'probe' }),
    ])
    expect(runLines()).toEqual([expect.objectContaining({ outcome: 'failed' })])
  })
})

describe('testJobContext', () => {
  test('its http, sources and db fail with a clear message until replaced', async () => {
    const ctx = testJobContext()
    await expect(
      ctx.http.getCached('poe-ninja', 'https://h.test/'),
    ).rejects.toThrow('this test context has no http client')
    await expect(
      (ctx.sources.fetch as () => Promise<unknown>)(),
    ).rejects.toThrow('this test context has no sources')
    expect(() => ctx.db.select()).toThrow('this test context has no database')
    expect(testJobContext({ jobId: 'j-9' }).jobId).toBe('j-9')
  })
})

const onlyRun = () => {
  const runs = store.runs().filter(run => run.parentRunId === null)
  expect(runs).toHaveLength(1)
  return runs[0] as NonNullable<(typeof runs)[0]>
}

const eventsOf = async (runId: string) =>
  (await store.get(runId))?.events.map(e => e.message) ?? []

describe('wrap: the run log', () => {
  test('opens a run before the handler and closes it succeeded with counts, label, raw hash and finished_at', async () => {
    let openDuringHandler: unknown
    await wrap(
      defineJob({
        name: 'probe',
        description: 'probe',
        data: z.object({ n: z.number() }),
        source: 'ninja',
        dataset: 'leagues',
        handler: async (_data, ctx) => {
          openDuringHandler = onlyRun().status
          ctx.run.count({ fetched: 4, upserted: 3 })
          ctx.run.setLabel('0.3.1')
          ctx.run.setRawHash('f'.repeat(64))
          await setTimeout(20)
        },
      }),
      logger,
      runtime,
    )([pgJob({ id: 'job-5', data: { n: 2 }, expireInSeconds: 60 })])
    expect(openDuringHandler).toBe('running')
    const run = onlyRun()
    expect(run).toMatchObject({
      jobId: 'job-5',
      job: 'probe',
      source: 'ninja',
      dataset: 'leagues',
      trigger: 'cron',
      startedBy: null,
      params: { n: 2 },
      status: 'succeeded',
      attempt: 1,
      fetched: 4,
      upserted: 3,
      sourceVersion: '0.3.1',
      rawHash: 'f'.repeat(64),
      error: null,
    })
    const ms = (run.finishedAt?.getTime() ?? 0) - run.startedAt.getTime()
    expect(ms).toBeGreaterThanOrEqual(15)
    expect(ms).toBeLessThan(1000)
    expect(run.expiresAt.getTime() - run.startedAt.getTime()).toBe(60_000)
    expect(runLines()).toEqual([
      expect.objectContaining({ outcome: 'completed' }),
    ])
  })

  test('closes the run failed with the scrubbed error and still rethrows for pg-boss', async () => {
    const secret = 'pw-secret-7781'
    runtime = { ...runtime, redactor: createRedactor({ DB_PASSWORD: secret }) }
    const boom = new Error(`connect with ${secret} failed`)
    await expect(
      wrap(
        probe(() => {
          throw boom
        }),
        logger,
        runtime,
      )([pgJob()]),
    ).rejects.toMatchObject({
      name: 'Error',
      message: 'connect with [REDACTED] failed',
    })
    expect(onlyRun()).toMatchObject({
      status: 'failed',
      error: { name: 'Error', message: 'connect with [REDACTED] failed' },
    })
    expect(JSON.stringify(store.runs())).not.toContain(secret)
  })

  test('closes the run failed when the job data fails its schema, without calling the handler', async () => {
    const handler = vi.fn()
    await expect(
      wrap(probe(handler), logger, runtime)([pgJob({ data: { n: 'x' } })]),
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(handler).not.toHaveBeenCalled()
    expect(onlyRun()).toMatchObject({
      status: 'failed',
      error: { name: 'ZodError' },
      params: { n: 'x' },
    })
  })

  test('_run is removed before a strict schema parses the data', async () => {
    const seen: unknown[] = []
    await wrap(
      defineJob({
        name: 'probe',
        description: 'probe',
        data: z.strictObject({ n: z.number() }),
        handler: data => seen.push(data),
      }),
      logger,
      runtime,
    )([pgJob({ data: { _run: { trigger: 'cli', by: 'tiago' }, n: 1 } })])
    expect(seen).toEqual([{ n: 1 }])
    expect(onlyRun()).toMatchObject({
      trigger: 'cli',
      startedBy: 'tiago',
      params: { n: 1 },
      status: 'succeeded',
    })
  })

  test('an invalid _run fails the run as cron with an event, without calling the handler', async () => {
    const handler = vi.fn()
    await expect(
      wrap(
        probe(handler),
        logger,
        runtime,
      )([pgJob({ data: { _run: { trigger: 'nope', token: 'tk-1' }, n: 1 } })]),
    ).rejects.toMatchObject({ name: 'InvalidRunMeta' })
    expect(handler).not.toHaveBeenCalled()
    const run = onlyRun()
    expect(run).toMatchObject({
      trigger: 'cron',
      startedBy: null,
      status: 'failed',
      error: { name: 'InvalidRunMeta', message: 'invalid _run metadata' },
    })
    const stored = await store.get(run.id)
    expect(stored?.events).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'invalid _run metadata',
        data: { _run: { trigger: 'nope', token: '[REDACTED]' } },
      }),
    ])
  })

  test('a run the store cannot open fails the job without calling the handler', async () => {
    const handler = vi.fn()
    const refusing: RunStore = {
      ...store,
      open: () => Promise.reject(new Error('db down')),
    }
    await expect(
      wrap(probe(handler), logger, { ...runtime, runStore: refusing })([
        pgJob(),
      ]),
    ).rejects.toThrow('db down')
    expect(handler).not.toHaveBeenCalled()
    expect(runLines()).toEqual([expect.objectContaining({ outcome: 'failed' })])
  })

  test('a run the store cannot close is logged and the job still completes', async () => {
    const failing: RunStore = {
      ...store,
      close: () => Promise.reject(new Error('db down')),
    }
    await wrap(
      probe(() => 'ok'),
      logger,
      { ...runtime, runStore: failing },
    )([pgJob()])
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        level: 50,
        msg: 'run log close failed',
        errorName: 'Error',
      }),
    )
    expect(runLines()).toEqual([
      expect.objectContaining({ outcome: 'completed' }),
    ])
    expect(onlyRun().status).toBe('running')
  })

  test('a retry writes the event attempt 2 started on the same run', async () => {
    const job = probe(() => {
      throw new Error('first')
    })
    await expect(
      wrap(job, logger, runtime)([pgJob({ id: 'job-r', retryCount: 0 })]),
    ).rejects.toThrow('first')
    await wrap(
      probe(() => 'ok'),
      logger,
      runtime,
    )([pgJob({ id: 'job-r', retryCount: 1 })])
    const run = onlyRun()
    expect(run).toMatchObject({ attempt: 2, status: 'succeeded', error: null })
    expect(await eventsOf(run.id)).toEqual(['attempt 2 started'])
  })

  test('a job with runLog false writes no run and its ctx.run throws', async () => {
    const calls: string[] = []
    const watching: RunStore = new Proxy(store, {
      get(target, key: string) {
        calls.push(key)
        return Reflect.get(target, key) as unknown
      },
    })
    let thrown: unknown
    await wrap(
      defineJob({
        name: 'quiet',
        description: 'quiet',
        data: z.strictObject({}),
        runLog: false,
        handler: (_data, ctx) => {
          try {
            void ctx.run.event('info', 's', 'm')
          } catch (error) {
            thrown = error
          }
        },
      }),
      logger,
      { ...runtime, runStore: watching },
    )([pgJob({ data: { _run: { trigger: 'admin' } } })])
    expect(calls).toEqual([])
    expect(store.runs()).toEqual([])
    expect(thrown).toEqual(new Error('this job has runLog: false'))
  })

  test('three events fired without waiting are all written before the close, in order', async () => {
    await wrap(
      probe((_data, ctx) => {
        void ctx.run.event('info', 's', 'one')
        void ctx.run.event('info', 's', 'two')
        void ctx.run.event('info', 's', 'three')
      }),
      logger,
      runtime,
    )([pgJob()])
    const run = onlyRun()
    expect(run.status).toBe('succeeded')
    expect(await eventsOf(run.id)).toEqual(['one', 'two', 'three'])
  })

  test('params holding a secret in a renamed field are stored redacted', async () => {
    const secret = 'sk-live-99887766'
    runtime = { ...runtime, redactor: createRedactor({ API_KEY: secret }) }
    await wrap(
      defineJob({
        name: 'probe',
        description: 'probe',
        data: z.object({ auth: z.string(), password: z.string() }),
        handler: () => null,
      }),
      logger,
      runtime,
    )([pgJob({ data: { auth: secret, password: 'hunter2-long' } })])
    expect(onlyRun().params).toEqual({
      auth: '[REDACTED]',
      password: '[REDACTED]',
    })
    expect(JSON.stringify(store.runs())).not.toContain(secret)
  })

  test('a handler that settles after the signal aborted closes the run expired', async () => {
    const controller = new AbortController()
    await wrap(
      probe(() => {
        controller.abort(new Error('job expired'))
      }),
      logger,
      runtime,
    )([pgJob({ signal: controller.signal })])
    expect(onlyRun()).toMatchObject({
      status: 'expired',
      error: { name: 'Expired', message: 'job expired' },
    })
  })

  test('a handler that throws after the signal aborted closes the run expired, not failed', async () => {
    const controller = new AbortController()
    await expect(
      wrap(
        probe(() => {
          controller.abort(new Error('job expired'))
          throw new Error('late failure')
        }),
        logger,
        runtime,
      )([pgJob({ signal: controller.signal })]),
    ).rejects.toMatchObject({ message: 'late failure' })
    expect(onlyRun()).toMatchObject({
      status: 'expired',
      error: { name: 'Expired', message: 'job expired' },
    })
  })

  test('a signal aborted while pending events are written keeps the run succeeded', async () => {
    const controller = new AbortController()
    const abortingStore: RunStore = {
      ...store,
      event: async (runId, input) => {
        await new Promise(resolve => setImmediate(resolve))
        controller.abort(new Error('resolved'))
        return store.event(runId, input)
      },
    }
    await wrap(
      probe((_data, ctx) => {
        void ctx.run.event('info', 's', 'written after the handler returned')
      }),
      logger,
      { ...runtime, runStore: abortingStore },
    )([pgJob({ signal: controller.signal })])
    expect(controller.signal.aborted).toBe(true)
    expect(onlyRun()).toMatchObject({ status: 'succeeded', error: null })
  })

  test('a protected text in a thrown error reaches neither the log lines nor the rethrown error', async () => {
    const transcript =
      'the quick brown fox jumps over the lazy dog again and again'
    const failed: unknown = await wrap(
      probe((_data, ctx) => {
        ctx.run.protect(transcript)
        throw Object.assign(new Error(`llm rejected: ${transcript}`), {
          cause: new Error(transcript),
        })
      }),
      logger,
      runtime,
    )([pgJob()]).catch((error: unknown) => error)
    expect(failed).toMatchObject({
      name: 'Error',
      message: 'llm rejected: [REDACTED]: [REDACTED]',
    })
    expect(failed).not.toHaveProperty('cause')
    expect(String((failed as Error).stack)).not.toContain(transcript)
    expect(out.text()).not.toContain(transcript.slice(0, 32))
    expect(errorLines()).toEqual([
      expect.objectContaining({
        msg: 'job failed',
        err: expect.objectContaining({
          message: 'llm rejected: [REDACTED]: [REDACTED]',
        }) as unknown,
      }),
    ])
  })

  test('the cause messages of a thrown error stay in the rethrown and logged message, redacted', async () => {
    const secret = 'pw-cause-3307'
    const failed: unknown = await wrap(
      probe(() => {
        throw new Error('Failed query: select 1', {
          cause: new Error(`canceling statement for ${secret}`, {
            cause: new Error('root reason'),
          }),
        })
      }),
      logger,
      { ...runtime, redactor: createRedactor({ DB_PASSWORD: secret }) },
    )([pgJob()]).catch((error: unknown) => error)
    const message =
      'Failed query: select 1: canceling statement for [REDACTED]: root reason'
    expect(failed).toMatchObject({ message })
    expect(errorLines()).toEqual([
      expect.objectContaining({
        msg: 'job failed',
        err: expect.objectContaining({ message }) as unknown,
      }),
    ])
    expect(out.text()).not.toContain(secret)
  })

  test('a wrapped query error keeps the first code of its cause chain in the run, the rethrown error and the log', async () => {
    const failed: unknown = await wrap(
      probe(() => {
        throw new Error('Failed query: select 1', {
          cause: Object.assign(new Error('invalid input syntax'), {
            code: '22P02',
          }),
        })
      }),
      logger,
      runtime,
    )([pgJob()]).catch((error: unknown) => error)
    const message = 'Failed query: select 1: invalid input syntax'
    expect(failed).toMatchObject({ code: '22P02', message })
    expect(store.runs()[0]?.error).toEqual({
      name: 'Error',
      code: '22P02',
      message,
    })
    expect(errorLines()).toEqual([
      expect.objectContaining({
        msg: 'job failed',
        err: expect.objectContaining({ code: '22P02', message }) as unknown,
      }),
    ])
  })

  test('a store that cannot open the run fails the job with a redacted error', async () => {
    const secret = 'pw-open-5521'
    const refusing: RunStore = {
      ...store,
      open: () => Promise.reject(new Error(`no route to ${secret}`)),
    }
    await expect(
      wrap(probe(vi.fn()), logger, {
        ...runtime,
        runStore: refusing,
        redactor: createRedactor({ DB_PASSWORD: secret }),
      })([pgJob()]),
    ).rejects.toMatchObject({ message: 'no route to [REDACTED]' })
    expect(out.text()).not.toContain(secret)
  })

  test('a runLog false job rethrows and logs its error with secrets redacted', async () => {
    const secret = 'pw-quiet-8810'
    await expect(
      wrap(
        defineJob({
          name: 'quiet',
          description: 'quiet',
          data: z.strictObject({}),
          runLog: false,
          handler: () => {
            throw new Error(`login with ${secret} failed`)
          },
        }),
        logger,
        { ...runtime, redactor: createRedactor({ DB_PASSWORD: secret }) },
      )([pgJob()]),
    ).rejects.toMatchObject({ message: 'login with [REDACTED] failed' })
    expect(out.text()).not.toContain(secret)
  })

  test('a failing handler with a failing close rethrows the handler error and logs the close failure', async () => {
    const failing: RunStore = {
      ...store,
      close: () => Promise.reject(new Error('db down')),
    }
    await expect(
      wrap(
        probe(() => {
          throw new Error('handler broke')
        }),
        logger,
        { ...runtime, runStore: failing },
      )([pgJob()]),
    ).rejects.toMatchObject({ message: 'handler broke' })
    expect(out.lines()).toContainEqual(
      expect.objectContaining({
        msg: 'run log close failed',
        errorName: 'Error',
      }),
    )
    expect(runLines()).toEqual([expect.objectContaining({ outcome: 'failed' })])
  })

  test('text protected by one run is not scrubbed from the next run of the same worker', async () => {
    const transcript =
      'the quick brown fox jumps over the lazy dog again and again'
    await wrap(
      probe(async (data, ctx) => {
        if (data.n === 1) ctx.run.protect(transcript)
        await ctx.run.event('info', 's', transcript)
      }),
      logger,
      runtime,
    )([
      pgJob({ id: 'job-a', data: { n: 1 } }),
      pgJob({ id: 'job-b', data: { n: 2 } }),
    ])
    const byJob = new Map<string | null, string[]>()
    for (const run of store.runs()) byJob.set(run.jobId, await eventsOf(run.id))
    expect(byJob.get('job-a')).toEqual(['[REDACTED]'])
    expect(byJob.get('job-b')).toEqual([transcript])
  })

  test('who started a run is stored redacted, without NUL', async () => {
    const secret = 'pw-by-4410'
    await wrap(
      probe(() => null),
      logger,
      {
        ...runtime,
        redactor: createRedactor({ DB_PASSWORD: secret }),
      },
    )([
      pgJob({ id: 'job-s', data: { _run: { trigger: 'admin', by: secret } } }),
      pgJob({
        id: 'job-n',
        data: { _run: { trigger: 'admin', by: 'ti\u0000ago' } },
      }),
    ])
    const by = new Map(store.runs().map(run => [run.jobId, run.startedBy]))
    expect(by.get('job-s')).toBe('[REDACTED]')
    expect(by.get('job-n')).not.toContain('\u0000')
    expect(by.get('job-n')).toMatch(/^ti.ago$/)
  })
})

describe('wrap: a database error', () => {
  test('the thrown and logged error keeps the database reason and drops the query params', async () => {
    const message = ['Failed query: select $1', 'params: private words']
    const failed = new Error(message.join(String.fromCharCode(10)), {
      cause: Object.assign(new Error('canceling statement'), { code: '57014' }),
    })
    const job = probe(() => {
      throw failed
    })
    await expect(
      wrap(job, logger, runtime)([pgJob({ data: { n: 1 } })]),
    ).rejects.toMatchObject({
      message: 'Failed query: select $1: canceling statement',
      code: '57014',
    })
    expect(out.text()).toContain('canceling statement')
    expect(out.text()).not.toContain('private words')
  })
})

describe('wrap: per-job results', () => {
  test('a handler that returns gives completed', async () => {
    expect(
      await wrap(
        probe(() => 'done'),
        logger,
        runtime,
      )([pgJob({ id: 'job-ok' })]),
    ).toEqual([{ id: 'job-ok', status: 'completed' }])
  })

  test('a handler that throws FinalJobError gives deadletter and closes the run failed', async () => {
    const results = await wrap(
      probe(() => {
        throw new FinalJobError('repoe mods drifted', {
          cause: new Error('IncreasedLife13.required_level'),
        })
      }),
      logger,
      runtime,
    )([pgJob({ id: 'job-final' })])
    expect(results).toEqual([
      {
        id: 'job-final',
        status: 'deadletter',
        output: {
          name: 'FinalJobError',
          message: 'repoe mods drifted: IncreasedLife13.required_level',
        },
      },
    ])
    const [run] = store.runs()
    expect(run).toMatchObject({ status: 'failed' })
    expect(errorLines()).toHaveLength(1)
  })

  test('a handler that throws any other error rejects, so pg-boss retries it', async () => {
    await expect(
      wrap(
        probe(() => {
          throw new Error('socket hang up')
        }),
        logger,
        runtime,
      )([pgJob({ id: 'job-retry' })]),
    ).rejects.toThrow('socket hang up')
  })
})

describe('runJobOnce', () => {
  test("runJobOnce returns the handler's value and logs the run", async () => {
    const job = defineJob({
      name: 'probe',
      description: 'probe',
      data: z.object({ n: z.number() }),
      source: 'manual',
      dataset: 'probe',
      retry: { expireInSeconds: 120 },
      handler: (data, ctx) => {
        ctx.run.count({ upserted: 1 })
        return { doubled: data.n * 2 }
      },
    })
    const value = await runJobOnce(job, runtime, {
      logger,
      id: 'once-1',
      data: { n: 21, _run: { trigger: 'cli', by: 'tiago' } },
    })
    expect(value).toEqual({ doubled: 42 })
    const [run] = store.runs()
    expect(store.runs()).toHaveLength(1)
    expect(run).toMatchObject({
      jobId: 'once-1',
      job: 'probe',
      source: 'manual',
      dataset: 'probe',
      trigger: 'cli',
      startedBy: 'tiago',
      params: { n: 21 },
      status: 'succeeded',
      upserted: 1,
    })
    expect(
      (run?.expiresAt.getTime() ?? 0) - (run?.startedAt.getTime() ?? 0),
    ).toBe(120_000)
  })

  test('runJobOnce rethrows the handler error and closes the run failed', async () => {
    const job = probe(() => {
      throw new Error('broken')
    })
    await expect(runJobOnce(job, runtime, { logger })).rejects.toThrow('broken')
    expect(store.runs()[0]?.status).toBe('failed')
  })

  test('runJobOnce gives the handler its signal and runs as the first attempt', async () => {
    const controller = new AbortController()
    const job = probe((_data, ctx) => {
      controller.abort()
      return ctx.signal.aborted
    })
    const value = await runJobOnce(job, runtime, {
      logger,
      data: { n: 1 },
      signal: controller.signal,
    })
    expect(value).toBe(true)
    expect(store.runs()[0]).toMatchObject({ attempt: 1 })
  })

  test('runJobOnce returns the value of a job that keeps no run log', async () => {
    const job = defineJob({
      name: 'quiet',
      description: 'quiet',
      data: z.object({}),
      runLog: false,
      handler: () => 'done',
    })
    expect(await runJobOnce(job, runtime, { logger })).toBe('done')
    expect(store.runs()).toEqual([])
  })
})

import { setTimeout } from 'node:timers/promises'
import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import type { Job as PgJob } from 'pg-boss'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { defineJob, type JobContext } from './define.ts'
import { wrap } from './run.ts'

let out: Capture
let logger: Logger

beforeEach(() => {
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
      )([pgJob()]),
    ).rejects.toBe(boom)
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
      wrap(probe(handler), logger)([pgJob({ data: { n: 'x' } })]),
    ).rejects.toBeInstanceOf(z.ZodError)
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
      )([pgJob({ data: { n: 'data-secret-61' } })]),
    ).rejects.toBeInstanceOf(z.ZodError)
    expect(errorLines()).toHaveLength(1)
    expect(out.text()).not.toContain('data-secret-61')
  })

  test('passes and logs the retry count', async () => {
    const seen: number[] = []
    await wrap(
      probe((_data, ctx) => seen.push(ctx.retryCount)),
      logger,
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
    )([pgJob({ id: 'job-9', signal })])
    expect(ctxSeen?.signal).toBe(signal)
    expect(ctxSeen?.jobId).toBe('job-9')
  })

  test('a scheduled job with data null is parsed as {}', async () => {
    const seen: unknown[] = []
    await wrap(
      probe(data => seen.push(data)),
      logger,
    )([pgJob({ data: null })])
    expect(seen).toEqual([{ n: 1 }])
    expect(runLines()).toEqual([
      expect.objectContaining({ outcome: 'completed' }),
    ])
  })
})

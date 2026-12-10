import type { RunView } from '@poe2/db'
import type { JobControl, RunStatusView } from '@poe2/jobs'
import { describe, expect, test, vi } from 'vitest'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { jobRunStatus, listJobs, runJob } from './jobs.ts'
import { testToolContext } from './test-context.ts'

const RUN_ID = '0190d7a2-1c3e-7000-8000-000000000001'
const T0 = new Date(Date.UTC(2026, 0, 1))

const startSpy = () =>
  vi.fn<JobControl['start']>(() =>
    Promise.resolve({ started: true, runId: RUN_ID, jobId: 'job-1' }),
  )

function fakeControl(overrides: Partial<JobControl> = {}): JobControl {
  return {
    list: () => [
      {
        name: 'video',
        description: 'summarize a video',
        cron: null,
        source: 'youtube',
        dataset: 'summary',
        chat: true,
        onDemand: true,
        params: { type: 'object' },
      },
    ],
    start: vi.fn(() =>
      Promise.resolve({ started: true, runId: RUN_ID, jobId: 'job-1' }),
    ),
    status: () => Promise.resolve(undefined),
    close: () => Promise.resolve(),
    ...overrides,
  }
}

function view(overrides: Partial<RunView> = {}): RunView {
  return {
    id: RUN_ID,
    parentRunId: null,
    jobId: 'job-1',
    job: 'video',
    source: 'youtube',
    dataset: 'summary',
    trigger: 'tool',
    startedBy: null,
    params: { id: 'a' },
    status: 'running',
    attempt: 1,
    startedAt: T0,
    finishedAt: null,
    expiresAt: T0,
    fetched: 2,
    upserted: 1,
    deleted: 0,
    skipped: 0,
    sourceVersion: null,
    rawHash: null,
    cost: {},
    error: null,
    runKey: 'a',
    ...overrides,
  }
}

const ctxWith = (jobs: JobControl) => testToolContext({ jobs })

async function toolError(promise: unknown): Promise<ToolError> {
  const error: unknown = await Promise.resolve(promise).catch((e: unknown) => e)
  if (!(error instanceof ToolError)) {
    throw new Error(`expected a ToolError, got ${String(error)}`)
  }
  return error
}

describe('job tools', () => {
  test.each([
    ['list_jobs', () => listJobs.handler({}, testToolContext())],
    ['run_job', () => runJob.handler({ job: 'video' }, testToolContext())],
    [
      'job_run_status',
      () => jobRunStatus.handler({ runId: RUN_ID }, testToolContext()),
    ],
  ])('J1 %s without ctx.jobs says it needs the database', async (_, call) => {
    const error = await toolError(
      (async () => {
        await call()
      })(),
    )
    expect(error.message).toMatch(/needs the database/)
  })

  test('J2 list_jobs gives each chat job name, description and params', () => {
    expect(listJobs.handler({}, ctxWith(fakeControl()))).toEqual({
      jobs: [
        {
          name: 'video',
          description: 'summarize a video',
          params: { type: 'object' },
        },
      ],
    })
  })

  test('J3 run_job starts the job through ctx.jobs and returns its run id', async () => {
    const start = startSpy()
    const result = await runJob.handler(
      { job: 'video', params: { id: 'a' } },
      ctxWith(fakeControl({ start })),
    )

    expect(result).toEqual({ runId: RUN_ID, started: true })
    expect(start).toHaveBeenCalledWith('video', { id: 'a' }, null)
  })

  test('J12 run_job of a job already queued or running answers that run with started false', async () => {
    const start = vi.fn<JobControl['start']>(() =>
      Promise.resolve({ started: false, runId: RUN_ID, jobId: 'job-1' }),
    )
    const result = await runJob.handler(
      { job: 'video', params: { id: 'a' } },
      ctxWith(fakeControl({ start })),
    )
    expect(result).toEqual({ runId: RUN_ID, started: false })
  })

  test('run_job without params sends {}', async () => {
    const start = startSpy()
    await runJob.handler({ job: 'video' }, ctxWith(fakeControl({ start })))
    expect(start).toHaveBeenCalledWith('video', {}, null)
  })

  test('J4 an unknown job is a ToolError naming it', async () => {
    const control = fakeControl({
      start: () =>
        Promise.resolve({ refused: 'unknown_job', message: 'unknown job: x' }),
    })
    const error = await toolError(
      runJob.handler({ job: 'x' }, ctxWith(control)),
    )
    expect(error.message).toBe('unknown job: x')
  })

  test('J5 invalid params list every issue', async () => {
    const control = fakeControl({
      start: () =>
        Promise.resolve({
          refused: 'invalid_params',
          message: 'invalid params for job video',
          issues: [
            { path: ['id'], message: 'expected string' },
            { path: ['n'], message: 'too big' },
          ],
        }),
    })
    const error = await toolError(
      runJob.handler({ job: 'video' }, ctxWith(control)),
    )
    expect(error.message).toBe(
      'Invalid params: id: expected string; n: too big',
    )
  })

  test('J6 job_run_status asks for the last 50 events and returns status, counts, events and children', async () => {
    const events = Array.from({ length: 50 }, (_, i) => ({
      id: `e${String(i + 70)}`,
      runId: RUN_ID,
      time: new Date(T0.getTime() + (i + 70) * 1000),
      level: 'info' as const,
      step: 'fetch',
      message: `event ${String(i + 70)}`,
      data: { secretish: 'not for chat' },
    }))
    const found: RunStatusView = {
      run: view(),
      events,
      eventCount: 120,
      children: [view({ id: 'child', dataset: 'mods', status: 'failed' })],
      waitingForWorker: false,
    }
    const status = vi.fn<JobControl['status']>(() => Promise.resolve(found))

    const result = await jobRunStatus.handler(
      { runId: RUN_ID },
      ctxWith(fakeControl({ status })),
    )

    expect(status).toHaveBeenCalledWith(RUN_ID, { eventLimit: 50 })
    expect(result).toEqual({
      status: 'running',
      trigger: 'tool',
      startedBy: null,
      attempt: 1,
      startedAt: T0.toISOString(),
      finishedAt: null,
      counts: { fetched: 2, upserted: 1, deleted: 0, skipped: 0 },
      error: null,
      waitingForWorker: false,
      events: events.map(event => ({
        time: event.time.toISOString(),
        level: 'info',
        step: 'fetch',
        message: event.message,
      })),
      eventCount: 120,
      children: [
        {
          dataset: 'mods',
          status: 'failed',
          attempt: 1,
          counts: { fetched: 2, upserted: 1, deleted: 0, skipped: 0 },
          error: null,
        },
      ],
    })
  })

  test('J11 job_run_status of a queued run says it is waiting for a worker', async () => {
    const found: RunStatusView = {
      run: view({ status: 'queued', attempt: 0 }),
      events: [],
      eventCount: 0,
      children: [],
      waitingForWorker: true,
    }
    const result = await jobRunStatus.handler(
      { runId: RUN_ID },
      ctxWith(fakeControl({ status: () => Promise.resolve(found) })),
    )
    expect(result).toMatchObject({ status: 'queued', waitingForWorker: true })
  })

  test('J7 job_run_status of an unknown id says there is no such run', async () => {
    const error = await toolError(
      jobRunStatus.handler({ runId: RUN_ID }, ctxWith(fakeControl())),
    )
    expect(error.message).toBe(`no run ${RUN_ID}`)
  })

  test('J8 job_run_status with a run id that is not a uuid is invalid input', async () => {
    const result = await registry.call(
      'job_run_status',
      { runId: 'x' },
      ctxWith(fakeControl()),
    )
    expect(result.kind).toBe('invalid_input')
  })

  test('J9 a queue the worker has not registered is a ToolError with its message', async () => {
    const control = fakeControl({
      start: () =>
        Promise.resolve({
          refused: 'queue_missing',
          message: 'the worker has not registered job video yet',
        }),
    })
    const error = await toolError(
      runJob.handler({ job: 'video' }, ctxWith(control)),
    )
    expect(error.message).toBe('the worker has not registered job video yet')
  })

  test('J10 any other error is rethrown as is', async () => {
    const boom = new Error('db down')
    const control = fakeControl({ start: () => Promise.reject(boom) })
    await expect(
      runJob.handler({ job: 'video' }, ctxWith(control)),
    ).rejects.toBe(boom)
  })

  test('the registry lists the job tools and the comparison', () => {
    expect(registry.list().map(tool => tool.name)).toEqual([
      'ping',
      'league_state',
      'economy_leagues',
      'kb_search',
      'import_guide_links',
      'list_jobs',
      'run_job',
      'job_run_status',
      'compare_items',
      'load_skill',
      'memory_save',
    ])
  })
})

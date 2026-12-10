import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import {
  withLogContext,
  withoutDbValues,
  type Logger,
  type RedactedError,
} from '@poe2/core'
import type { JobResult, Job as PgJob } from 'pg-boss'
import {
  FinalJobError,
  resolveRetry,
  type Job,
  type JobContext,
  type JobRuntime,
} from './define.ts'
import {
  createRunLog,
  disabledRunLog,
  errorName,
  flattenError,
  settle,
} from './run-log.ts'
import { InvalidRunMeta, RUN_META_KEY, readRunMeta } from './run-meta.ts'
import { unavailableModel } from './no-model.ts'
import { DEFAULT_JOB_SETTINGS } from './settings.ts'
import { refuseSend } from './send.ts'

export type Outcome = 'completed' | 'failed'

type HandlerContext = Omit<JobContext, 'run'>

class RedactedJobError extends Error {
  readonly code: string | undefined
  /** The handler threw a `FinalJobError`: no retry. */
  readonly final: boolean

  constructor({ name, code, message }: RedactedError, final: boolean) {
    super(message)
    this.name = name
    this.code = code
    this.final = final
  }
}

function redactThrown(
  redactor: { error(error: unknown): RedactedError },
  error: unknown,
): RedactedJobError {
  if (error instanceof RedactedJobError) return error
  return new RedactedJobError(
    // the values go before flattening: the logger cuts a message at `params:`,
    // which would take the database's reason with it
    redactor.error(flattenError(withoutDbValues(error))),
    error instanceof FinalJobError,
  )
}

async function runWithoutLog(
  job: Job,
  pgJob: PgJob<unknown>,
  ctx: HandlerContext,
): Promise<unknown> {
  const data = job.data.parse(readRunMeta(pgJob.data).rest)
  return await job.handler(data, { ...ctx, run: disabledRunLog })
}

async function runWithLog(
  job: Job,
  log: Logger,
  { runStore, redactor }: JobRuntime,
  pgJob: PgJob<unknown>,
  ctx: HandlerContext,
): Promise<unknown> {
  const { meta, rest, problem } = readRunMeta(pgJob.data)
  const runRedactor = redactor.forRun()
  const attempt = pgJob.retryCount + 1
  const startedAt = new Date()
  const runId = await runStore.open({
    jobId: pgJob.id,
    job: job.name,
    source: job.source ?? null,
    dataset: job.dataset ?? null,
    trigger: meta.trigger,
    startedBy: meta.by === null ? null : runRedactor.text(meta.by),
    params: runRedactor.value(rest),
    attempt,
    startedAt,
    expiresAt: new Date(startedAt.getTime() + pgJob.expireInSeconds * 1000),
  })
  const handle = createRunLog({
    store: runStore,
    redactor: runRedactor,
    logger: log,
    signal: pgJob.signal,
    runId,
    attempt,
  })
  if (attempt > 1) {
    void handle.log.event('info', 'run', `attempt ${String(attempt)} started`)
  }
  const settled = await settle(() => {
    if (problem !== undefined) {
      void handle.log.event(
        'error',
        'run',
        `invalid ${RUN_META_KEY} metadata`,
        {
          [RUN_META_KEY]: problem.value,
        },
      )
      throw new InvalidRunMeta(`invalid ${RUN_META_KEY} metadata`)
    }
    const data = job.data.parse(rest)
    return job.handler(data, { ...ctx, run: handle.log })
  }, pgJob.signal)
  await handle.flush()
  try {
    await handle.close(settled, pgJob.signal)
  } catch (error) {
    log.error({ errorName: errorName(error), runId }, 'run log close failed')
  }
  if (settled.threw) {
    throw redactThrown(runRedactor, settled.error)
  }
  return settled.value
}

function runOne(
  job: Job,
  log: Logger,
  runtime: JobRuntime,
  pgJob: PgJob<unknown>,
): Promise<unknown> {
  return withLogContext({ jobId: pgJob.id }, async () => {
    const { retryCount } = pgJob
    const startedAt = performance.now()
    let outcome: Outcome = 'failed'
    const ctx: HandlerContext = {
      logger: log,
      jobId: pgJob.id,
      retryCount,
      signal: pgJob.signal,
      http: runtime.http,
      sources: runtime.sources,
      db: runtime.db,
      rawStore: runtime.rawStore,
      send: runtime.send ?? refuseSend,
      model: runtime.model ?? unavailableModel,
      settings: runtime.settings ?? DEFAULT_JOB_SETTINGS,
    }
    try {
      const value =
        job.runLog === false
          ? await runWithoutLog(job, pgJob, ctx)
          : await runWithLog(job, log, runtime, pgJob, ctx)
      outcome = 'completed'
      return value
    } catch (error) {
      const redacted = redactThrown(runtime.redactor, error)
      log.error({ err: redacted }, 'job failed')
      throw redacted
    } finally {
      const durationMs =
        Math.round((performance.now() - startedAt) * 1000) / 1000
      log.info({ retryCount, durationMs, outcome }, 'job run')
    }
  })
}

/**
 * The pg-boss handler of `job`, registered with `perJobResults`. A handler
 * that throws `FinalJobError` ends its job as `deadletter`, which skips the
 * remaining retries; any other error is rethrown, so pg-boss retries it.
 */
export function wrap(
  job: Job,
  logger: Logger,
  runtime: JobRuntime,
): (jobs: PgJob<unknown>[]) => Promise<JobResult[]> {
  const log = logger.child({ job: job.name })
  return async jobs => {
    const results: JobResult[] = []
    for (const pgJob of jobs) {
      try {
        await runOne(job, log, runtime, pgJob)
        results.push({ id: pgJob.id, status: 'completed' })
      } catch (error) {
        if (!(error instanceof RedactedJobError) || !error.final) throw error
        results.push({
          id: pgJob.id,
          status: 'deadletter',
          output: { name: error.name, message: error.message },
        })
      }
    }
    return results
  }
}

export type RunJobOnceOptions = {
  logger: Logger
  /** The job data, `_run` included. */
  data?: unknown
  id?: string
  signal?: AbortSignal
}

/**
 * Runs `job` once in this process, without pg-boss, the way the worker runs
 * it: the run is opened, logged and closed. Returns the handler's value and
 * rethrows its error, redacted.
 */
export function runJobOnce(
  job: Job,
  runtime: JobRuntime,
  {
    logger,
    data = {},
    id = randomUUID(),
    signal = new AbortController().signal,
  }: RunJobOnceOptions,
): Promise<unknown> {
  const pgJob: PgJob<unknown> = {
    id,
    name: job.name,
    data,
    expireInSeconds: resolveRetry(job).expireInSeconds,
    heartbeatSeconds: null,
    retryCount: 0,
    signal,
  }
  return runOne(job, logger.child({ job: job.name }), runtime, pgJob)
}

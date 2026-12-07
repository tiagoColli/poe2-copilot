import { performance } from 'node:perf_hooks'
import { withLogContext, type Logger, type RedactedError } from '@poe2/core'
import type { Job as PgJob } from 'pg-boss'
import type { Job, JobContext, JobRuntime } from './define.ts'
import { createRunLog, disabledRunLog, errorName, settle } from './run-log.ts'
import { InvalidRunMeta, RUN_META_KEY, readRunMeta } from './run-meta.ts'

export type Outcome = 'completed' | 'failed'

type HandlerContext = Omit<JobContext, 'run'>

class RedactedJobError extends Error {
  readonly code: string | undefined

  constructor({ name, code, message }: RedactedError) {
    super(message)
    this.name = name
    this.code = code
  }
}

function messageWithCauses(error: Error): string {
  const seen = new Set<unknown>([error])
  let message = error.message
  let cause = error.cause
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause)
    message += `: ${cause.message}`
    cause = cause.cause
  }
  return message
}

function redactThrown(
  redactor: { error(error: unknown): RedactedError },
  error: unknown,
): RedactedJobError {
  if (error instanceof RedactedJobError) return error
  const flat =
    error instanceof Error
      ? Object.assign(new Error(messageWithCauses(error)), {
          name: error.name,
          code: (error as { code?: unknown }).code,
        })
      : error
  return new RedactedJobError(redactor.error(flat))
}

async function runWithoutLog(
  job: Job,
  pgJob: PgJob<unknown>,
  ctx: HandlerContext,
): Promise<void> {
  const data = job.data.parse(readRunMeta(pgJob.data).rest)
  await job.handler(data, { ...ctx, run: disabledRunLog })
}

async function runWithLog(
  job: Job,
  log: Logger,
  { runStore, redactor }: JobRuntime,
  pgJob: PgJob<unknown>,
  ctx: HandlerContext,
): Promise<void> {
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
}

function runOne(
  job: Job,
  log: Logger,
  runtime: JobRuntime,
  pgJob: PgJob<unknown>,
): Promise<void> {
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
    }
    try {
      if (job.runLog === false) await runWithoutLog(job, pgJob, ctx)
      else await runWithLog(job, log, runtime, pgJob, ctx)
      outcome = 'completed'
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

export function wrap(
  job: Job,
  logger: Logger,
  runtime: JobRuntime,
): (jobs: PgJob<unknown>[]) => Promise<void> {
  const log = logger.child({ job: job.name })
  return async jobs => {
    for (const pgJob of jobs) await runOne(job, log, runtime, pgJob)
  }
}

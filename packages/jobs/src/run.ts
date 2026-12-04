import { performance } from 'node:perf_hooks'
import { withLogContext, type Logger } from '@poe2/core'
import type { Job as PgJob } from 'pg-boss'
import type { Job } from './define.ts'

export type Outcome = 'completed' | 'failed'

function runOne(job: Job, log: Logger, pgJob: PgJob<unknown>): Promise<void> {
  return withLogContext({ jobId: pgJob.id }, async () => {
    const { retryCount } = pgJob
    const startedAt = performance.now()
    let outcome: Outcome = 'failed'
    try {
      const data = job.data.parse(pgJob.data ?? {})
      await job.handler(data, {
        logger: log,
        jobId: pgJob.id,
        retryCount,
        signal: pgJob.signal,
      })
      outcome = 'completed'
    } catch (error) {
      log.error({ err: error }, 'job failed')
      throw error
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
): (jobs: PgJob<unknown>[]) => Promise<void> {
  const log = logger.child({ job: job.name })
  return async jobs => {
    for (const pgJob of jobs) await runOne(job, log, pgJob)
  }
}

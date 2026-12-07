import type { HttpClient, Logger, Redactor } from '@poe2/core'
import type { Db, RunStore } from '@poe2/db'
import type { SourceName, Sources } from '@poe2/sources'
import type { QueueOptions } from 'pg-boss'
import type { z } from 'zod'
import type { RunLog } from './run-log.ts'

/**
 * What a handler gets from the worker. `http`, `sources` and `db` are shared
 * by every job of the process; a job never builds a client or a pool.
 */
export type JobContext = {
  logger: Logger
  jobId: string
  retryCount: number
  signal: AbortSignal
  http: HttpClient<SourceName>
  sources: Sources<SourceName>
  db: Db
  /** The run log of this job: events, counts, cost, datasets and protected text. */
  run: RunLog
}

export type JobRuntime = Pick<JobContext, 'http' | 'sources' | 'db'> & {
  runStore: RunStore
  redactor: Redactor
}

export type RetryOptions = Pick<
  QueueOptions,
  | 'retryLimit'
  | 'retryDelay'
  | 'retryBackoff'
  | 'retryDelayMax'
  | 'expireInSeconds'
>

export type Job<S extends z.ZodObject = z.ZodObject> = {
  name: string
  description: string
  data: S
  retry?: RetryOptions
  /** pg-boss cron expression, evaluated in UTC. */
  cron?: string
  /** The source this job imports from, stored on its runs. */
  source?: string
  /** The dataset this job imports, stored on its runs. */
  dataset?: string
  /** `false` writes no run for this job; `ctx.run` then throws on use. */
  runLog?: false
  handler(data: z.output<S>, ctx: JobContext): unknown
}

export function defineJob<S extends z.ZodObject>(job: Job<S>): Job<S> {
  return job
}

export type ResolvedRetry = {
  retryLimit: number
  retryDelay: number
  retryBackoff: boolean
  retryDelayMax: number | null
  expireInSeconds: number
}

export const DEFAULT_RETRY: Readonly<ResolvedRetry> = Object.freeze({
  retryLimit: 2,
  retryDelay: 1,
  retryBackoff: true,
  retryDelayMax: null,
  expireInSeconds: 900,
})

export function resolveRetry(job: Pick<Job, 'retry'>): ResolvedRetry {
  return { ...DEFAULT_RETRY, ...job.retry }
}

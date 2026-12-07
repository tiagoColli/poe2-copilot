import type { HttpClient, Logger } from '@poe2/core'
import type { Db } from '@poe2/db'
import type { SourceName, Sources } from '@poe2/sources'
import type { QueueOptions } from 'pg-boss'
import type { z } from 'zod'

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
}

export type JobRuntime = Pick<JobContext, 'http' | 'sources' | 'db'>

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

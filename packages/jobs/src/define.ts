import type { Logger } from '@poe2/core'
import type { QueueOptions } from 'pg-boss'
import type { z } from 'zod'

export type JobContext = {
  logger: Logger
  jobId: string
  retryCount: number
  signal: AbortSignal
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

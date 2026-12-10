import type {
  HttpClient,
  JobSettings,
  Logger,
  RawStore,
  Redactor,
} from '@poe2/core'
import type { Db, RunStore, RunTrigger } from '@poe2/db'
import type { Bound } from '@poe2/model'
import type { SourceName, Sources } from '@poe2/sources'
import type { QueueOptions, SendOptions } from 'pg-boss'
import type { z } from 'zod'
import type { RunLog } from './run-log.ts'

export type JobSendOptions = SendOptions & {
  /** Who started the run, stored as the job's `_run` data. */
  run?: { trigger: RunTrigger; by: string }
}

/**
 * Queues another job. Resolves to the job id, or `null` when the queue's
 * singleton rules dropped it.
 */
export type JobSender = <S extends z.ZodObject>(
  job: Job<S>,
  data: z.input<S>,
  options?: JobSendOptions,
) => Promise<string | null>

/**
 * What a handler gets from the worker. `http`, `sources`, `db` and
 * `rawStore` are shared by every job of the process; a job never builds a
 * client, a pool or a store.
 */
export type JobContext = {
  logger: Logger
  jobId: string
  retryCount: number
  signal: AbortSignal
  http: HttpClient<SourceName>
  sources: Sources<SourceName>
  db: Db
  rawStore: RawStore
  /** Queues another job. Rejects in a process with no job queue. */
  send: JobSender
  /** Model calls, recorded as the system's. Rejects in a process with no model client. */
  model: Bound
  /** The settings of the chat's scheduled jobs, read from the worker's config. */
  settings: JobSettings
  /** The run log of this job: events, counts, cost, datasets and protected text. */
  run: RunLog
}

export type JobRuntime = Pick<
  JobContext,
  'http' | 'sources' | 'db' | 'rawStore'
> & {
  runStore: RunStore
  redactor: Redactor
  /** Set by the runner, which owns the queue. */
  send?: JobSender
  /** The model client, bound to the system recorder; unset without `OPENROUTER_API_KEY`. */
  model?: Bound
  /** From the worker's config; unset means the defaults. */
  settings?: JobSettings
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
  /** `true` lets the chat tools list and start this job. */
  chat?: true
  /** What one run works on (a video id, a URL hash): starts with another key are other runs. */
  runKey?(data: z.output<S>): string
  handler(data: z.output<S>, ctx: JobContext): unknown
}

/**
 * A failure that a retry cannot fix, such as a source whose data no longer
 * matches its schema. The job fails at once, without its remaining retries.
 */
export class FinalJobError extends Error {
  override name = 'FinalJobError'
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

import { ConfigError, type Logger } from '@poe2/core'
import { JOB_SCHEMA } from '@poe2/db'
import { PgBoss } from 'pg-boss'
import { resolveRetry, type Job, type JobRuntime } from './define.ts'
import type { JobList } from './list.ts'
import { wrap } from './run.ts'
import { createJobSender } from './send.ts'

export type JobRunnerOptions = {
  url: string
  jobs: JobList
  disabledSchedules: readonly string[]
  /** Jobs this process neither schedules nor works; sent ones wait in their queue. */
  disabledJobs?: readonly string[]
  logger: Logger
  /** The client, the sources and the database every handler gets. */
  runtime: JobRuntime
  schema?: string
}

export type JobRunner = {
  boss: PgBoss
  stop: () => Promise<void>
}

export function checkDisabledSchedules(
  jobs: JobList,
  disabled: readonly string[],
): void {
  for (const name of disabled) {
    const job = jobs.get(name)
    if (job === undefined) {
      throw new ConfigError(`JOBS_DISABLED_SCHEDULES: unknown job "${name}"`)
    }
    if (job.cron === undefined) {
      throw new ConfigError(
        `JOBS_DISABLED_SCHEDULES: job "${name}" has no schedule`,
      )
    }
  }
}

export function checkDisabledJobs(
  jobs: JobList,
  disabled: readonly string[],
): void {
  for (const name of disabled) {
    if (jobs.get(name) === undefined) {
      throw new ConfigError(`JOBS_DISABLED: unknown job "${name}"`)
    }
  }
}

export async function syncSchedules(
  boss: PgBoss,
  jobs: JobList,
  disabled: readonly string[],
  logger: Logger,
): Promise<void> {
  const wanted = jobs
    .list()
    .filter(
      (job): job is Job & { cron: string } =>
        job.cron !== undefined && !disabled.includes(job.name),
    )
  for (const job of wanted) await boss.schedule(job.name, job.cron, {})
  const wantedNames = new Set(wanted.map(job => job.name))
  const unscheduled: string[] = []
  for (const { name, key } of await boss.getSchedules()) {
    if (wantedNames.has(name) && key === '') continue
    await boss.unschedule(name, key)
    unscheduled.push(name)
  }
  logger.info({ scheduled: [...wantedNames], unscheduled }, 'schedules synced')
}

export async function startBoss(
  boss: Pick<PgBoss, 'start' | 'stop'>,
): Promise<void> {
  try {
    await boss.start()
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined)
    if (error instanceof Error && /not installed/.test(error.message)) {
      throw new ConfigError('Job tables are missing: run pnpm db:migrate')
    }
    if (error instanceof Error && /requires migrations/.test(error.message)) {
      throw new ConfigError('Job tables are out of date: run pnpm db:migrate')
    }
    throw error
  }
}

async function registerJobs(
  boss: PgBoss,
  jobs: JobList,
  disabled: readonly string[],
  logger: Logger,
  runtime: JobRuntime,
): Promise<void> {
  for (const job of jobs.list()) {
    await boss.createQueue(job.name)
    await boss.updateQueue(job.name, resolveRetry(job))
    if (disabled.includes(job.name)) continue
    await boss.work(
      job.name,
      { batchSize: 1, perJobResults: true },
      wrap(job, logger, runtime),
    )
  }
  if (disabled.length > 0) logger.info({ disabled }, 'jobs disabled')
}

export async function startJobRunner({
  url,
  jobs,
  disabledSchedules,
  disabledJobs = [],
  logger,
  runtime,
  schema = JOB_SCHEMA,
}: JobRunnerOptions): Promise<JobRunner> {
  checkDisabledSchedules(jobs, disabledSchedules)
  checkDisabledJobs(jobs, disabledJobs)
  const boss = new PgBoss({ connectionString: url, schema, migrate: false })
  boss.on('error', error => {
    logger.error({ err: error }, 'job runner error')
  })
  boss.on('warning', warning => {
    logger.warn(
      { warning: warning.message, data: warning.data },
      'job runner warning',
    )
  })
  await startBoss(boss)
  try {
    await registerJobs(boss, jobs, disabledJobs, logger, {
      ...runtime,
      send: createJobSender(boss),
    })
    await syncSchedules(
      boss,
      jobs,
      [...new Set([...disabledSchedules, ...disabledJobs])],
      logger,
    )
  } catch (error) {
    await boss.stop({ graceful: false }).catch(() => undefined)
    throw error
  }
  let stopping: Promise<void> | undefined
  return {
    boss,
    stop: () => (stopping ??= boss.stop({ graceful: true, timeout: 30_000 })),
  }
}

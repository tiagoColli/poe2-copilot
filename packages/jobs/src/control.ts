import type { Logger, Redactor } from '@poe2/core'
import {
  getRun,
  isJobLive,
  JOB_SCHEMA,
  type Db,
  type RunTrigger,
  type RunWithDetails,
} from '@poe2/db'
import type pg from 'pg'
import { PgBoss, type ConstructorOptions } from 'pg-boss'
import type { JobInfo, JobList } from './list.ts'
import { startBoss } from './runner.ts'
import {
  isRefusal,
  planStart,
  type StartRefusal,
  type StartScope,
} from './start-plan.ts'
import { JobQueueMissing, startJob, type StartedRun } from './start.ts'

export type StartResult = StartedRun | StartRefusal

export type RunStatusView = RunWithDetails & { waitingForWorker: boolean }

export type JobControl = {
  list(): JobInfo[]
  start(name: string, params: unknown, by: string | null): Promise<StartResult>
  status(
    runId: string,
    options?: { eventLimit?: number },
  ): Promise<RunStatusView | undefined>
  close(): Promise<void>
}

export type ControlBoss = Pick<PgBoss, 'start' | 'stop' | 'send' | 'on'>

export type JobControlOptions = {
  pool: pg.Pool
  db: Db
  jobs: JobList
  redactor: Redactor
  logger: Logger
  trigger: RunTrigger
  scope: StartScope
  bossSchema?: string
  now?: () => Date
  createBoss?: (options: ConstructorOptions) => ControlBoss
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function createJobControl({
  pool,
  db,
  jobs,
  redactor,
  logger,
  trigger,
  scope,
  bossSchema = JOB_SCHEMA,
  now = () => new Date(),
  createBoss = options => new PgBoss(options),
}: JobControlOptions): JobControl {
  let starting: Promise<ControlBoss> | undefined
  let closing: Promise<void> | undefined

  async function bootBoss(): Promise<ControlBoss> {
    const boss = createBoss({
      db: { executeSql: (text, values) => pool.query(text, values) },
      schema: bossSchema,
      migrate: false,
      supervise: false,
      schedule: false,
      registerInstance: false,
    })
    boss.on('error', error => {
      logger.error({ err: redactor.error(error) }, 'job control error')
    })
    await startBoss(boss)
    return boss
  }

  function ready(): Promise<ControlBoss> {
    if (closing !== undefined) {
      return Promise.reject(new Error('job control is closed'))
    }
    if (starting !== undefined) return starting
    const attempt = bootBoss()
    starting = attempt
    attempt.catch(() => {
      if (starting === attempt) starting = undefined
    })
    return attempt
  }

  return {
    list: () => jobs.info().filter(job => scope === 'all' || job.chat),

    async start(name, params, by) {
      const plan = planStart(jobs, name, params, {
        trigger,
        by,
        scope,
        now: now(),
        redactor,
      })
      if (isRefusal(plan)) return plan
      const boss = await ready()
      try {
        return await startJob({ pool, boss, plan, bossSchema })
      } catch (error) {
        if (!(error instanceof JobQueueMissing)) throw error
        return { refused: 'queue_missing', message: error.message }
      }
    },

    async status(runId, { eventLimit } = {}) {
      if (!UUID.test(runId)) return undefined
      const found = await getRun(
        db,
        runId,
        now(),
        eventLimit === undefined ? {} : { eventLimit },
      )
      if (found === undefined) return undefined
      const { run } = found
      if (run.status !== 'queued') return { ...found, waitingForWorker: false }
      const live =
        run.jobId !== null &&
        (await isJobLive(db, { name: run.job, jobId: run.jobId, bossSchema }))
      return live
        ? { ...found, waitingForWorker: true }
        : {
            ...found,
            run: { ...run, status: 'abandoned' },
            waitingForWorker: false,
          }
    },

    close() {
      closing ??= (async () => {
        const boss = await starting?.catch(() => undefined)
        starting = undefined
        await boss?.stop({ graceful: false })
      })()
      return closing
    },
  }
}

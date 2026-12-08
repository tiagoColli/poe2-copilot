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
import {
  checkLockTimeout,
  StartRefused,
  startJob,
  type StartedRun,
} from './start.ts'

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
  startLockTimeoutMs?: number
  createBoss?: (options: ConstructorOptions) => ControlBoss
}

function settled(found: RunWithDetails | undefined): RunStatusView | undefined {
  return found === undefined ? undefined : { ...found, waitingForWorker: false }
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
  startLockTimeoutMs,
  createBoss = options => new PgBoss(options),
}: JobControlOptions): JobControl {
  if (startLockTimeoutMs !== undefined) checkLockTimeout(startLockTimeoutMs)
  let starting: Promise<ControlBoss> | undefined
  let closing: Promise<void> | undefined

  async function bootBoss(): Promise<ControlBoss> {
    await pool.query('select 1')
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

  function queuedJobLive(run: RunWithDetails['run']): Promise<boolean> {
    if (run.jobId === null) return Promise.resolve(false)
    return isJobLive(db, { name: run.job, jobId: run.jobId, bossSchema })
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
        return await startJob({
          pool,
          boss,
          plan,
          bossSchema,
          ...(startLockTimeoutMs === undefined
            ? {}
            : { lockTimeoutMs: startLockTimeoutMs }),
        })
      } catch (error) {
        if (!(error instanceof StartRefused)) throw error
        return { refused: error.refused, message: error.message }
      }
    },

    async status(runId, { eventLimit } = {}) {
      if (!UUID.test(runId)) return undefined
      const read = () =>
        getRun(db, runId, now(), eventLimit === undefined ? {} : { eventLimit })
      const found = await read()
      if (found?.run.status !== 'queued') return settled(found)
      if (await queuedJobLive(found.run)) {
        return { ...found, waitingForWorker: true }
      }
      const again = await read()
      if (again?.run.status !== 'queued') return settled(again)
      return {
        ...again,
        run: { ...again.run, status: 'abandoned' },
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

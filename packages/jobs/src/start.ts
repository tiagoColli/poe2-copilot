import { randomUUID } from 'node:crypto'
import {
  createRunStore,
  findActiveRun,
  withClientTransaction,
  type SqlExecutor,
} from '@poe2/db'
import type pg from 'pg'
import type { PgBoss } from 'pg-boss'
import type { StartPlan } from './start-plan.ts'

export const QUEUE_NOT_FOUND = 'PGBOSS_QUEUE_NOT_FOUND'
export const START_LOCK_TIMEOUT_MS = 5000
const LOCK_NOT_AVAILABLE = '55P03'
const FOREIGN_KEY_VIOLATION = '23503'

export class StartRefused extends Error {
  override name = 'StartRefused'
  readonly refused: 'queue_missing' | 'busy'

  constructor(
    refused: 'queue_missing' | 'busy',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.refused = refused
  }
}

export type StartedRun = { started: boolean; runId: string; jobId: string }

export type StartJobOptions = {
  pool: pg.Pool
  boss: Pick<PgBoss, 'send'>
  plan: StartPlan
  bossSchema: string
  lockTimeoutMs?: number
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === code
  )
}

function isQueueFkey(error: unknown): boolean {
  return (
    hasCode(error, FOREIGN_KEY_VIOLATION) &&
    (error as { constraint?: unknown }).constraint === 'q_fkey'
  )
}

function queueMissing(error: unknown): boolean {
  return (
    hasCode(error, QUEUE_NOT_FOUND) ||
    isQueueFkey(error) ||
    (error instanceof Error && isQueueFkey(error.cause))
  )
}

export function checkLockTimeout(ms: number): number {
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new RangeError(
      `startLockTimeoutMs must be a whole number of milliseconds above 0, got ${String(ms)}`,
    )
  }
  return ms
}

async function takeStartLock(
  executor: SqlExecutor,
  plan: StartPlan,
  lockTimeoutMs: number,
): Promise<void> {
  await executor.executeSql("select set_config('lock_timeout', $1, true)", [
    `${String(lockTimeoutMs)}ms`,
  ])
  try {
    await executor.executeSql(
      'select pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`job-start:${plan.lockKey}`],
    )
  } catch (error) {
    if (!hasCode(error, LOCK_NOT_AVAILABLE)) throw error
    throw new StartRefused(
      'busy',
      `another start of job ${plan.job.name} is in progress: try again`,
      { cause: error },
    )
  }
}

export async function startJob({
  pool,
  boss,
  plan,
  bossSchema,
  lockTimeoutMs = START_LOCK_TIMEOUT_MS,
}: StartJobOptions): Promise<StartedRun> {
  const name = plan.job.name
  checkLockTimeout(lockTimeoutMs)
  try {
    return await withClientTransaction(pool, async ({ db, executor }) => {
      await takeStartLock(executor, plan, lockTimeoutMs)
      const now = plan.queue.startedAt
      const active = await findActiveRun(db, {
        key: plan.key,
        now,
        bossSchema,
      })
      if (active !== undefined) return { started: false, ...active }

      const jobId = randomUUID()
      const runId = await createRunStore(db).queue({ ...plan.queue, jobId })
      const sent = await boss.send(name, plan.data, { id: jobId, db: executor })
      if (sent === null) throw new Error(`pg-boss did not enqueue job ${name}`)
      return { started: true, runId, jobId }
    })
  } catch (error) {
    if (!queueMissing(error)) throw error
    throw new StartRefused(
      'queue_missing',
      `the worker has not registered job ${name} yet: restart or deploy the worker`,
      { cause: error },
    )
  }
}

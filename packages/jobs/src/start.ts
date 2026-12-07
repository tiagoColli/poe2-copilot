import { randomUUID } from 'node:crypto'
import { createRunStore, findActiveRun, withClientTransaction } from '@poe2/db'
import type pg from 'pg'
import type { PgBoss } from 'pg-boss'
import type { StartPlan } from './start-plan.ts'

export const QUEUE_NOT_FOUND = 'PGBOSS_QUEUE_NOT_FOUND'

export class JobQueueMissing extends Error {
  override name = 'JobQueueMissing'
}

export type StartedRun = { started: boolean; runId: string; jobId: string }

export type StartJobOptions = {
  pool: pg.Pool
  boss: Pick<PgBoss, 'send'>
  plan: StartPlan
  bossSchema: string
}

function isQueueMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === QUEUE_NOT_FOUND
  )
}

export async function startJob({
  pool,
  boss,
  plan,
  bossSchema,
}: StartJobOptions): Promise<StartedRun> {
  const name = plan.job.name
  return withClientTransaction(pool, async ({ db, executor }) => {
    await executor.executeSql(
      'select pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`job-start:${plan.lockKey}`],
    )
    const now = plan.queue.startedAt
    const active = await findActiveRun(db, { key: plan.key, now, bossSchema })
    if (active !== undefined) return { started: false, ...active }

    const jobId = randomUUID()
    const runId = await createRunStore(db).queue({ ...plan.queue, jobId })
    let sent: string | null
    try {
      sent = await boss.send(name, plan.data, { id: jobId, db: executor })
    } catch (error) {
      if (isQueueMissing(error)) {
        throw new JobQueueMissing(
          `the worker has not registered job ${name} yet: restart or deploy the worker`,
          { cause: error },
        )
      }
      throw error
    }
    if (sent === null) throw new Error(`pg-boss did not enqueue job ${name}`)
    return { started: true, runId, jobId }
  })
}

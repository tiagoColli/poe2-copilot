import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type pg from 'pg'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { createDb } from './client.ts'
import { ingestRuns } from './schema/index.ts'
import { testDatabaseUrl } from './test-databases.ts'
import { withClientTransaction } from './transaction.ts'

const handle = createDb(testDatabaseUrl(), { onError: () => undefined })
const { db, pool } = handle

afterAll(async () => {
  await handle.close()
})

function holdNextClient(): () => pg.PoolClient | undefined {
  let held: pg.PoolClient | undefined
  pool.once('acquire', (client: pg.PoolClient) => {
    held = client
  })
  return () => held
}

async function insertRun(tx: typeof db, jobId: string): Promise<void> {
  await tx.insert(ingestRuns).values({
    jobId,
    job: 'tx-test',
    trigger: 'cli',
    status: 'queued',
    attempt: 0,
    startedAt: new Date(),
    expiresAt: new Date(),
  })
}

async function runExists(jobId: string): Promise<boolean> {
  const rows = await db
    .select({ id: ingestRuns.id })
    .from(ingestRuns)
    .where(eq(ingestRuns.jobId, jobId))
  return rows.length > 0
}

async function backendPid(
  query: () => Promise<{ rows: unknown[] }>,
): Promise<number> {
  const { rows } = await query()
  return (rows[0] as { pid: number }).pid
}

describe('withClientTransaction', () => {
  test('T1 a resolved fn commits and releases the client', async () => {
    const jobId = randomUUID()
    const result = await withClientTransaction(pool, async ({ db: tx }) => {
      await insertRun(tx, jobId)
      return 'done'
    })

    expect(result).toBe('done')
    expect(await runExists(jobId)).toBe(true)
    expect(pool.idleCount).toBe(pool.totalCount)
    await db.delete(ingestRuns).where(eq(ingestRuns.jobId, jobId))
  })

  test('T2 a throwing fn rolls back, rethrows and releases the client', async () => {
    const jobId = randomUUID()
    const failure = new Error('boom')

    await expect(
      withClientTransaction(pool, async ({ db: tx }) => {
        await insertRun(tx, jobId)
        throw failure
      }),
    ).rejects.toBe(failure)

    expect(await runExists(jobId)).toBe(false)
    expect(pool.idleCount).toBe(pool.totalCount)
  })

  test('T3 the executor and the db share one connection', async () => {
    const [fromDb, fromExecutor] = await withClientTransaction(
      pool,
      async ({ db: tx, executor }) => [
        await backendPid(() => tx.execute(sql`select pg_backend_pid() as pid`)),
        await backendPid(() =>
          executor.executeSql('select pg_backend_pid() as pid'),
        ),
      ],
    )
    expect(fromExecutor).toBe(fromDb)
  })

  test('T4 a failed rollback rethrows the original error and drops the client', async () => {
    const failure = new Error('boom')
    let pid = 0

    await expect(
      withClientTransaction(pool, async ({ executor }) => {
        pid = await backendPid(() =>
          executor.executeSql('select pg_backend_pid() as pid'),
        )
        await db.execute(sql`select pg_terminate_backend(${pid})`)
        throw failure
      }),
    ).rejects.toBe(failure)

    const after = await backendPid(() =>
      db.execute(sql`select pg_backend_pid() as pid`),
    )
    expect(after).not.toBe(pid)
    expect(pool.idleCount).toBe(pool.totalCount)
  })

  test('T5 a connection error while the client is held is caught and drops the client', async () => {
    const held = holdNextClient()
    const removed: unknown[] = []
    const onRemove = (client: unknown) => removed.push(client)
    pool.on('remove', onRemove)
    const lost = new Error('connection lost')

    await withClientTransaction(pool, () => {
      expect(() => held()?.emit('error', lost)).not.toThrow()
      return Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(removed).toContain(held())
    })
    pool.off('remove', onRemove)
    expect(pool.idleCount).toBe(pool.totalCount)
  })

  test('T6 a released client keeps only the pool error listener', async () => {
    const held = holdNextClient()
    const before = await withClientTransaction(pool, () =>
      Promise.resolve(held()?.listenerCount('error')),
    )
    expect(before).toBe(1)
    expect(held()?.listenerCount('error')).toBe(1)
  })
})

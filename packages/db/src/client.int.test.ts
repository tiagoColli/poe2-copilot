import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, test } from 'vitest'
import { createDb, type DbHandle, type DbOptions } from './client.ts'
import { testDatabaseUrl } from './test-databases.ts'

const BOUND_MS = 300
const SLEEP_MS = 2000
const TIMER_SLACK_MS = 5

let open: DbHandle[] = []

afterEach(async () => {
  for (const handle of open.splice(0)) await handle.close()
  open = []
})

function database(options: DbOptions, connections?: number): DbHandle {
  const handle = createDb(testDatabaseUrl(), {
    key: 'TEST_DATABASE_URL',
    ...options,
  })
  if (connections !== undefined) handle.pool.options.max = connections
  open.push(handle)
  return handle
}

async function timed(run: () => Promise<unknown>) {
  const startedAt = performance.now()
  const error: unknown = await run().then(
    () => undefined,
    (caught: unknown) => caught,
  )
  return { error, ms: performance.now() - startedAt }
}

function expectInsideTheBound(ms: number) {
  expect(ms).toBeGreaterThanOrEqual(BOUND_MS - TIMER_SLACK_MS)
  expect(ms).toBeLessThan(SLEEP_MS)
}

const sleep = sql`select pg_sleep(${SLEEP_MS / 1000})`

describe('a statement timeout', () => {
  test('a statement over the timeout is cancelled with 57014 inside the bound', async () => {
    const { db, pool } = database({ statementTimeoutMs: BOUND_MS })
    const { error, ms } = await timed(() => db.execute(sleep))
    expect(error).toMatchObject({ cause: { code: '57014' } })
    expectInsideTheBound(ms)
    expect(pool.totalCount - pool.idleCount).toBe(0)
    const after = await db.execute<{ one: number }>(sql`select 1 as one`)
    expect(after.rows).toEqual([{ one: 1 }])
  })

  test('a timeout inside a transaction rolls it back and frees the connection', async () => {
    const { db, pool } = database({ statementTimeoutMs: BOUND_MS }, 1)
    await db.execute(sql`create temp table k6_rows (n int)`)
    const { error, ms } = await timed(() =>
      db.transaction(async tx => {
        await tx.execute(sql`insert into k6_rows values (1)`)
        await tx.execute(sleep)
      }),
    )
    expect(error).toMatchObject({ cause: { code: '57014' } })
    expectInsideTheBound(ms)
    const rows = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from k6_rows`,
    )
    expect(rows.rows).toEqual([{ count: 0 }])
    expect(pool.totalCount).toBe(1)
    expect(pool.idleCount).toBe(1)
  })

  test('a query waiting behind the hung one gets its connection', async () => {
    const { db } = database({ statementTimeoutMs: BOUND_MS }, 1)
    const startedAt = performance.now()
    const hung = timed(() => db.execute(sleep))
    const behind = db.execute<{ one: number }>(sql`select 1 as one`)
    expect((await hung).error).toMatchObject({ cause: { code: '57014' } })
    expect((await behind).rows).toEqual([{ one: 1 }])
    expect(performance.now() - startedAt).toBeLessThan(SLEEP_MS)
  })

  test('a statement under the timeout is left alone', async () => {
    const { db } = database({ statementTimeoutMs: BOUND_MS })
    const result = await db.execute(sql`select pg_sleep(0.05)`)
    expect(result.rows).toHaveLength(1)
  })

  test('every pooled connection carries the statement timeout', async () => {
    const { pool } = database({ statementTimeoutMs: BOUND_MS }, 2)
    const clients = [await pool.connect(), await pool.connect()]
    try {
      expect(pool.totalCount).toBe(2)
      for (const client of clients) {
        const shown = await client.query<{ statement_timeout: string }>(
          'show statement_timeout',
        )
        expect(shown.rows).toEqual([{ statement_timeout: '300ms' }])
      }
    } finally {
      for (const client of clients) client.release()
    }
  })
})

describe('a client timeout', () => {
  test('when the server does not cancel, the client gives up inside the bound', async () => {
    const { db, pool } = database({ queryTimeoutMs: BOUND_MS })
    const { error, ms } = await timed(() => db.execute(sleep))
    expect(error).toMatchObject({ cause: { message: 'Query read timeout' } })
    expectInsideTheBound(ms)
    expect(pool.totalCount).toBe(0)
    const after = await db.execute<{ one: number }>(sql`select 1 as one`)
    expect(after.rows).toEqual([{ one: 1 }])
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'
import type { Db } from './client.ts'
import {
  dropDatabase,
  hasVector,
  JOB_SCHEMA_VERSION,
  migrationCount,
  randomName,
  testConfig,
  testDatabaseUrl,
  urlForDatabase,
} from './test-databases.ts'
import { createTableSql, fixtureTable } from './test-fixture.ts'
import { DROP_DATABASE_MS } from './test-scratch-db.ts'
import { createTestDb, prepareTestDatabase, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const { db } = handle
const tableName = randomName('fixture')
const table = fixtureTable(tableName)
const past = new Date('2020-01-01T00:00:00Z')

async function rowCount(executor: Db = db): Promise<number> {
  return (await executor.select().from(table)).length
}

async function tableExists(executor: Db, name: string): Promise<boolean> {
  const result = await executor.execute<{ found: boolean }>(
    sql`select to_regclass(${name}) is not null as found`,
  )
  return result.rows[0]?.found === true
}

beforeAll(async () => {
  for (const statement of await createTableSql(table)) {
    await db.execute(sql.raw(statement))
  }
})

afterAll(async () => {
  await db.execute(sql.raw(`DROP TABLE IF EXISTS "${tableName}"`))
  await handle.close()
})

describe('withRollback', () => {
  test('round trip: fixture table from the TS schema accepts a typed insert and select', async () => {
    await withRollback(db, async tx => {
      const [inserted] = await tx
        .insert(table)
        .values({ bodyText: 'hello' })
        .returning()
      const [selected] = await tx
        .select()
        .from(table)
        .where(eq(table.bodyText, 'hello'))
      expect(selected).toEqual(inserted)
      expect(selected?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/)
      expect(selected?.createdAt).toBeInstanceOf(Date)
    })
  })

  test('a row inserted in one test is visible inside and gone after', async () => {
    await withRollback(db, async tx => {
      await tx.insert(table).values({ bodyText: 'kept?' })
      expect(await rowCount(tx)).toBe(1)
    })
    expect(await rowCount()).toBe(0)
  })

  test('a row inserted in one test is gone in the next', async () => {
    expect(await rowCount()).toBe(0)
  })

  test('a nested transaction inside withRollback is rolled back too', async () => {
    await withRollback(db, async tx => {
      await tx.transaction(async inner => {
        await inner.insert(table).values({ bodyText: 'nested' })
      })
      expect(await rowCount(tx)).toBe(1)
    })
    expect(await rowCount()).toBe(0)
  })

  test('an error thrown inside withRollback propagates and nothing is kept', async () => {
    await expect(
      withRollback(db, async tx => {
        await tx.insert(table).values({ bodyText: 'boom' })
        throw new Error('x')
      }),
    ).rejects.toThrow(new Error('x'))
    expect(await rowCount()).toBe(0)
  })

  test('a table created inside withRollback is gone after', async () => {
    const otherName = randomName('fixture')
    await withRollback(db, async tx => {
      for (const statement of await createTableSql(fixtureTable(otherName))) {
        await tx.execute(sql.raw(statement))
      }
      expect(await tableExists(tx, otherName)).toBe(true)
    })
    expect(await tableExists(db, otherName)).toBe(false)
  })

  test('returns what fn returns', async () => {
    expect(await withRollback(db, () => Promise.resolve(42))).toBe(42)
  })
})

describe('updated_at', () => {
  test('update() bumps updated_at', async () => {
    await withRollback(db, async tx => {
      const [row] = await tx
        .insert(table)
        .values({ bodyText: 'a', createdAt: past, updatedAt: past })
        .returning()
      if (row === undefined) throw new Error('insert returned nothing')
      const [updated] = await tx
        .update(table)
        .set({ bodyText: 'b' })
        .where(eq(table.id, row.id))
        .returning()
      expect(updated?.updatedAt.getTime()).toBeGreaterThan(past.getTime())
      expect(updated?.createdAt).toEqual(past)
    })
  })

  test('onConflictDoUpdate bumps updated_at', async () => {
    await withRollback(db, async tx => {
      const [row] = await tx
        .insert(table)
        .values({ bodyText: 'a', createdAt: past, updatedAt: past })
        .returning()
      if (row === undefined) throw new Error('insert returned nothing')
      const [upserted] = await tx
        .insert(table)
        .values({ id: row.id, bodyText: 'b' })
        .onConflictDoUpdate({ target: table.id, set: { bodyText: 'b' } })
        .returning()
      expect(upserted?.bodyText).toBe('b')
      expect(upserted?.updatedAt.getTime()).toBeGreaterThan(past.getTime())
    })
  })
})

describe('integration setup', () => {
  test('prepared the test database before any test ran', () => {
    expect(inject('testDatabasePrepared')).toBe(true)
  })

  test('the prepared test database has the pg-boss schema', async () => {
    expect(inject('testJobSchemaVersion')).toBe(JOB_SCHEMA_VERSION)
    const result = await db.execute<{ found: boolean }>(
      sql`select to_regnamespace('pgboss') is not null as found`,
    )
    expect(result.rows[0]?.found).toBe(true)
  })
})

describe('prepareTestDatabase', { timeout: 30_000 }, () => {
  const serverUrl = testDatabaseUrl()
  const name = `${randomName('poe2_prepare')}_test`
  const url = urlForDatabase(serverUrl, name)
  let root: string

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'poe2-prepare-'))
  })

  afterAll(async () => {
    rmSync(root, { recursive: true, force: true })
    await dropDatabase(serverUrl, name)
  }, DROP_DATABASE_MS)

  test('prepareTestDatabase creates a missing _test database and migrates it', async () => {
    const env = { TEST_DATABASE_URL: url }
    expect(await prepareTestDatabase(env, root)).toEqual({
      applied: migrationCount(),
      jobSchemaVersion: JOB_SCHEMA_VERSION,
    })
    expect(await hasVector(url)).toBe(true)
    expect(await prepareTestDatabase(env, root)).toEqual({
      applied: 0,
      jobSchemaVersion: JOB_SCHEMA_VERSION,
    })
  })
})

import { pgTable } from 'drizzle-orm/pg-core'
import { describe, expect, test } from 'vitest'
import { bytea } from './columns.ts'
import { createTableSql, fixtureTable } from './test-fixture.ts'

describe('column helpers', () => {
  test('generateMigration turns the fixture schema into CREATE TABLE SQL', async () => {
    const [statement, ...rest] = await createTableSql(fixtureTable('fixtures'))
    expect(rest).toEqual([])
    expect(statement).toMatch(/^CREATE TABLE "fixtures" \(/)
  })

  test('generated SQL for a fixture table uses snake_case columns', async () => {
    const [statement] = await createTableSql(fixtureTable('fixtures'))
    expect(statement).toContain('"body_text" text NOT NULL')
    expect(statement).toContain('"created_at"')
    expect(statement).toContain('"updated_at"')
    expect(statement).not.toMatch(/bodyText|createdAt|updatedAt/)
  })

  test('id() is uuid primary key default uuidv7()', async () => {
    const [statement] = await createTableSql(fixtureTable('fixtures'))
    expect(statement).toMatch(
      /"id" uuid PRIMARY KEY DEFAULT uuidv7\(\) NOT NULL/,
    )
  })

  test('bytea() generates a bytea column', async () => {
    const [statement] = await createTableSql(
      pgTable('blobs', { payload: bytea().notNull(), extra: bytea() }),
    )
    expect(statement).toContain('"payload" "bytea" NOT NULL')
    expect(statement).toMatch(/"extra" "bytea"(?! NOT NULL)/)
  })

  test('timestamps are timestamptz not null default now()', async () => {
    const [statement] = await createTableSql(fixtureTable('fixtures'))
    for (const column of ['created_at', 'updated_at']) {
      expect(statement).toContain(
        `"${column}" timestamp with time zone DEFAULT now() NOT NULL`,
      )
    }
  })
})

import * as api from 'drizzle-kit/api'
import { pgTable, text, type PgTable } from 'drizzle-orm/pg-core'
import { casing } from './casing.ts'
import { id, timestamps } from './columns.ts'
import { ReferenceDataError } from './reference-error.ts'

type Snapshot = { id: string }

const generateDrizzleJson = api.generateDrizzleJson as (
  imports: Record<string, unknown>,
  prevId?: string,
  schemaFilters?: string[],
  casingType?: typeof casing,
) => Snapshot
const generateMigration = api.generateMigration as (
  prev: Snapshot,
  cur: Snapshot,
) => Promise<string[]>

export function fixtureTable(name: string) {
  return pgTable(name, {
    id: id(),
    bodyText: text().notNull(),
    ...timestamps,
  })
}

export async function createTableSql(table: PgTable): Promise<string[]> {
  const empty = generateDrizzleJson({}, undefined, undefined, casing)
  const current = generateDrizzleJson({ table }, empty.id, undefined, casing)
  return generateMigration(empty, current)
}

export async function referenceError(
  promise: Promise<unknown>,
): Promise<ReferenceDataError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  if (!(error instanceof ReferenceDataError)) {
    throw new Error(`expected a ReferenceDataError, got ${String(error)}`)
  }
  return error
}

export function seedStatements(sql: string): string[] {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .split(';')
    .map(statement => statement.trim())
    .filter(statement => /\b(insert\s+into|copy)\b/i.test(statement))
}

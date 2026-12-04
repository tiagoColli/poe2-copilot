import * as api from 'drizzle-kit/api'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { casing } from './casing.ts'
import { id, timestamps } from './columns.ts'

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

export async function createTableSql(
  table: ReturnType<typeof fixtureTable>,
): Promise<string[]> {
  const empty = generateDrizzleJson({}, undefined, undefined, casing)
  const current = generateDrizzleJson({ table }, empty.id, undefined, casing)
  return generateMigration(empty, current)
}

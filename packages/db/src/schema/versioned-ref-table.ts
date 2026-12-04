import { getTableColumns } from 'drizzle-orm'
import { toSnakeCase } from 'drizzle-orm/casing'
import { jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { ReferenceDataError } from '../reference-error.ts'
import { gameVersions } from './game-versions.ts'

const fixedColumns = new Set([
  'id',
  'gameVersionId',
  'data',
  'createdAt',
  'updatedAt',
])

const fixedColumnNames = new Set([...fixedColumns].map(toSnakeCase))

function keyColumn() {
  return text().notNull()
}

function checkKeys(name: string, keys: readonly string[]): void {
  if (keys.length === 0) {
    throw new ReferenceDataError(
      `${name}: a versioned table needs at least one key`,
    )
  }
  const seen = new Set<string>()
  for (const key of keys) {
    const column = toSnakeCase(key)
    if (fixedColumnNames.has(column)) {
      throw new ReferenceDataError(
        `${name}: key column "${key}" has the name of a fixed column`,
      )
    }
    if (seen.has(column)) {
      throw new ReferenceDataError(
        `${name}: two key columns are named "${column}"`,
      )
    }
    seen.add(column)
  }
}

export function versionedRefTable<
  const N extends string,
  const K extends string,
>(name: N, keys: readonly [K, ...K[]]) {
  checkKeys(name, keys)
  const keyColumns = Object.fromEntries(
    keys.map(key => [key, keyColumn()]),
  ) as Record<K, ReturnType<typeof keyColumn>>
  const columns = {
    id: id(),
    gameVersionId: uuid()
      .notNull()
      .references(() => gameVersions.id),
    ...keyColumns,
    data: jsonb().notNull(),
    ...timestamps,
  }
  return pgTable(name, columns, t => [
    unique().on(t.gameVersionId, ...keys.map(key => t[key])),
  ])
}

export type VersionedRefTable = ReturnType<
  typeof versionedRefTable<string, never>
>

export function refKeyNames(table: VersionedRefTable): string[] {
  return Object.keys(getTableColumns(table)).filter(
    name => !fixedColumns.has(name),
  )
}

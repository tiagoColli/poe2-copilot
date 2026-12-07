import { getTableColumns } from 'drizzle-orm'
import { toSnakeCase } from 'drizzle-orm/casing'
import { jsonb, pgTable, text, unique } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { ReferenceDataError } from '../reference-error.ts'

const fixedColumns = new Set(['id', 'data', 'createdAt', 'updatedAt'])

const fixedColumnNames = new Set([...fixedColumns].map(toSnakeCase))

function keyColumn() {
  return text().notNull()
}

function checkKeys(name: string, keys: readonly string[]): void {
  if (keys.length === 0) {
    throw new ReferenceDataError(
      `${name}: a reference table needs at least one key`,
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

/**
 * A table of current reference data: text key columns, the source record as
 * `data` and one unique constraint over the keys. An import replaces it.
 */
export function refTable<const N extends string, const K extends string>(
  name: N,
  keys: readonly [K, ...K[]],
) {
  checkKeys(name, keys)
  const keyColumns = Object.fromEntries(
    keys.map(key => [key, keyColumn()]),
  ) as Record<K, ReturnType<typeof keyColumn>>
  const columns = {
    id: id(),
    ...keyColumns,
    data: jsonb().notNull(),
    ...timestamps,
  }
  return pgTable(name, columns, t => {
    const [first, ...rest] = keys.map(key => t[key])
    return first === undefined ? [] : [unique().on(first, ...rest)]
  })
}

export type RefTable = ReturnType<typeof refTable<string, never>>

export function refKeyNames(table: RefTable): string[] {
  return Object.keys(getTableColumns(table)).filter(
    name => !fixedColumns.has(name),
  )
}

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map(v => `'${v}'`).join(', '))})`
}

export function isJsonArray(column: AnyPgColumn): SQL {
  return sql`jsonb_typeof(${column}) = 'array'`
}

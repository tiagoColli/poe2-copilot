import { sql, type SQL } from 'drizzle-orm'
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core'

export function id() {
  return uuid()
    .primaryKey()
    .default(sql`uuidv7()`)
}

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
})

export const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => 'tsvector',
})

export function columnRef(name: string): SQL {
  return sql`${sql.identifier(name)}`
}

export type SearchWeight = 'A' | 'B'

export function textSearchConfig(language: SQL): SQL {
  return sql`case ${language} when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end`
}

export function searchVector(
  language: SQL,
  parts: readonly { sql: SQL; weight: SearchWeight }[],
): SQL {
  const config = textSearchConfig(language)
  return sql.join(
    parts.map(
      part =>
        sql`setweight(to_tsvector(${config}, ${part.sql}), ${sql.raw(`'${part.weight}'`)})`,
    ),
    sql` || `,
  )
}

export const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}

import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { bytea, id, timestamps } from '../columns.ts'

export const httpCache = pgTable(
  'http_cache',
  {
    id: id(),
    source: text().notNull(),
    method: text().notNull(),
    url: text().notNull(),
    status: integer().notNull(),
    headers: jsonb().$type<Record<string, string | string[]>>().notNull(),
    body: bytea().notNull(),
    etag: text(),
    lastModified: text(),
    fetchedAt: timestamp({ withTimezone: true }).notNull(),
    staleAt: timestamp({ withTimezone: true }).notNull(),
    deleteAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  t => [uniqueIndex().on(t.source, t.method, t.url), index().on(t.deleteAt)],
)

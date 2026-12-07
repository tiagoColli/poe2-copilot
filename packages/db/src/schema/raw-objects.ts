import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const rawObjects = pgTable(
  'raw_objects',
  {
    id: id(),
    hash: text().notNull(),
    source: text().notNull(),
    dataset: text().notNull(),
    label: text(),
    size: integer().notNull(),
    contentType: text().notNull(),
    storedAt: timestamp({ withTimezone: true }).notNull(),
    lastPutAt: timestamp({ withTimezone: true }).notNull(),
    location: text().notNull(),
    ...timestamps,
  },
  t => [
    unique().on(t.hash, t.source, t.dataset, t.label).nullsNotDistinct(),
    index().on(t.source, t.dataset, t.lastPutAt),
  ],
)

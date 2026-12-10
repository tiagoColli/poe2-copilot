import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  t => [index().on(t.identifier)],
)

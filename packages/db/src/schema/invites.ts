import { sql } from 'drizzle-orm'
import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { users } from './users.ts'

export const invites = pgTable(
  'invites',
  {
    id: id(),
    email: text().notNull().unique(),
    invitedByUserId: uuid().references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  t => [check('invites_email_lowercase', sql`${t.email} = lower(${t.email})`)],
)

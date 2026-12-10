import { pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { conversations } from './conversations.ts'
import { users } from './users.ts'

/**
 * What a conversation was about, written when it went quiet. One row per
 * conversation, replaced when the conversation goes quiet again. It outlives
 * the purge of the conversation's messages.
 */
export const conversationSummaries = pgTable(
  'conversation_summaries',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    summary: text().notNull(),
    /** The newest message time the summary covers, kept to the microsecond: compare it in SQL, never through a `Date`. */
    coveredUntil: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  t => [unique().on(t.conversationId)],
)

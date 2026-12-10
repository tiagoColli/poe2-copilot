import { sql } from 'drizzle-orm'
import { check, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { conversations } from './conversations.ts'
import { leagues } from './leagues.ts'
import { users } from './users.ts'

/**
 * What the user wants the chat to remember, one line per row. Kept until the
 * user deletes it, also when the conversation it came from is deleted or the
 * league it is tied to is gone.
 */
export const userMemory = pgTable(
  'user_memory',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text().notNull(),
    conversationId: uuid().references(() => conversations.id, {
      onDelete: 'set null',
    }),
    leagueId: uuid().references(() => leagues.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  t => [
    unique().on(t.userId, t.text),
    check(
      'user_memory_text_check',
      sql`char_length(${t.text}) between 1 and 200`,
    ),
  ],
)

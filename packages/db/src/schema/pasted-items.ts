import type { ParsedItem } from '@poe2/core'
import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { conversations } from './conversations.ts'
import { users } from './users.ts'

/** An item the user pasted into a message: the text as pasted, and what the parser made of it. */
export const pastedItems = pgTable(
  'pasted_items',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    originalText: text().notNull(),
    parsed: jsonb().$type<ParsedItem>().notNull(),
    ...timestamps,
  },
  t => [index('pasted_items_conversation_index').on(t.conversationId)],
)

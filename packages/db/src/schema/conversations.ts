import { desc } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { MESSAGE_STATUSES, type MessageStatus } from '@poe2/shapes'
import { id, timestamps } from '../columns.ts'
import { isJsonArray, oneOf } from './checks.ts'
import { users } from './users.ts'

export const MESSAGE_ROLES = ['user', 'assistant'] as const
export type MessageRole = (typeof MESSAGE_ROLES)[number]

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text(),
    titleSetByUser: boolean().notNull().default(false),
    currentMessageId: uuid().references((): AnyPgColumn => messages.id, {
      onDelete: 'set null',
    }),
    /** What replaces the messages up to the boundary in the model's history. Null with no boundary. */
    compactionSummary: text(),
    /** The last message the summary covers; null (also when that message is deleted) means no summary. */
    compactedThroughMessageId: uuid().references(
      (): AnyPgColumn => messages.id,
      { onDelete: 'set null' },
    ),
    compactedAt: timestamp({ withTimezone: true }),
    /** The background block built at the first turn, stored once: `{ version, text, builtOn, league }`. Cleared by the purge. */
    sessionContext: jsonb().$type<unknown>(),
    /** Set when the retention purge deleted the conversation's messages; the row, title and summary stay. */
    archivedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  t => [
    index('conversations_user_recent_index').on(
      t.userId,
      desc(t.updatedAt),
      desc(t.id),
    ),
  ],
)

export const messages = pgTable(
  'messages',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    parentId: uuid().references((): AnyPgColumn => messages.id),
    role: text().$type<MessageRole>().notNull(),
    parts: jsonb().$type<unknown[]>().notNull(),
    status: text().$type<MessageStatus>().notNull().default('complete'),
    model: text(),
    clientId: text(),
    ...timestamps,
  },
  t => [
    unique().on(t.conversationId, t.clientId),
    index().on(t.conversationId),
    index().on(t.parentId),
    index().on(t.userId),
    check('messages_role_check', oneOf(t.role, MESSAGE_ROLES)),
    check('messages_status_check', oneOf(t.status, MESSAGE_STATUSES)),
    check('messages_parts_check', isJsonArray(t.parts)),
  ],
)

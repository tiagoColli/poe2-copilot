import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import type { Origin } from '@poe2/shapes'
import { id, timestamps } from '../columns.ts'
import { isJsonArray, oneOf } from './checks.ts'
import { conversations, messages } from './conversations.ts'
import { users } from './users.ts'

export const TOOL_CALL_STATUSES = [
  'running',
  'ok',
  'error',
  'interrupted',
] as const
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number]

export const toolCalls = pgTable(
  'tool_calls',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid()
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    toolCallId: text().notNull(),
    name: text().notNull(),
    arguments: jsonb().$type<unknown>().notNull(),
    result: jsonb().$type<unknown>(),
    status: text().$type<ToolCallStatus>().notNull().default('running'),
    durationMs: integer(),
    origins: jsonb().$type<Origin[]>().notNull().default([]),
    ...timestamps,
  },
  t => [
    unique().on(t.messageId, t.toolCallId),
    index().on(t.conversationId),
    index().on(t.userId),
    check('tool_calls_status_check', oneOf(t.status, TOOL_CALL_STATUSES)),
    check('tool_calls_origins_check', isJsonArray(t.origins)),
  ],
)

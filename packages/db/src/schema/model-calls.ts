import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { oneOf } from './checks.ts'
import { conversations, messages } from './conversations.ts'
import { users } from './users.ts'

export const MODEL_CALL_PURPOSES = [
  'chat',
  'title',
  'summary',
  'memory',
] as const
export type ModelCallPurpose = (typeof MODEL_CALL_PURPOSES)[number]

export const MODEL_CALL_ENDS = [
  'stop',
  'length',
  'content-filter',
  'tool-calls',
  'error',
  'other',
  'aborted',
] as const
export type ModelCallEnd = (typeof MODEL_CALL_ENDS)[number]

/**
 * Spend history. The user, conversation and message references are cleared,
 * not deleted, when their row goes: the money was spent either way.
 */
export const modelCalls = pgTable(
  'model_calls',
  {
    id: id(),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    conversationId: uuid().references(() => conversations.id, {
      onDelete: 'set null',
    }),
    messageId: uuid().references(() => messages.id, { onDelete: 'set null' }),
    purpose: text().$type<ModelCallPurpose>().notNull(),
    model: text().notNull(),
    provider: text(),
    inputTokens: integer(),
    outputTokens: integer(),
    cachedTokens: integer(),
    cost: numeric({ precision: 14, scale: 8, mode: 'number' }),
    generationId: text(),
    ended: text().$type<ModelCallEnd>(),
    ...timestamps,
  },
  t => [
    index().on(t.userId, t.createdAt),
    index().on(t.conversationId),
    index().on(t.messageId),
    index('model_calls_missing_cost_index')
      .on(t.createdAt)
      .where(sql`${t.cost} is null and ${t.generationId} is not null`),
    check('model_calls_purpose_check', oneOf(t.purpose, MODEL_CALL_PURPOSES)),
    check(
      'model_calls_ended_check',
      sql`${t.ended} is null or ${oneOf(t.ended, MODEL_CALL_ENDS)}`,
    ),
  ],
)

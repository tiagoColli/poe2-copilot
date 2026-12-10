import type { MemoryChange } from '@poe2/core'
import { sql } from 'drizzle-orm'
import {
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { oneOf } from './checks.ts'
import { conversations } from './conversations.ts'
import { users } from './users.ts'

export const MEMORY_REVIEW_STATUSES = ['retry', 'done', 'failed'] as const
export type MemoryReviewStatus = (typeof MEMORY_REVIEW_STATUSES)[number]

/**
 * One automatic memory review of a conversation's summary. The pair
 * (conversation, `covered_until`) names a quiet period: the summary row is
 * replaced when the conversation is summarised again, so a review keeps its
 * own key. `changes` is what the pass did, for the next chat to mention.
 */
export const memoryReviews = pgTable(
  'memory_reviews',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    /** The summary's `covered_until`, to the microsecond: compare it in SQL, never through a `Date`. */
    coveredUntil: timestamp({ withTimezone: true }).notNull(),
    status: text().$type<MemoryReviewStatus>().notNull().default('retry'),
    attempts: integer().notNull().default(0),
    changes: jsonb().$type<MemoryChange[]>().notNull().default([]),
    /** When the review finished (`done` or `failed`). */
    reviewedAt: timestamp({ withTimezone: true }),
    /** When a chat's background first mentioned the changes. */
    toldAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  t => [
    unique().on(t.conversationId, t.coveredUntil),
    check(
      'memory_reviews_status_check',
      oneOf(t.status, MEMORY_REVIEW_STATUSES),
    ),
    check(
      'memory_reviews_changes_check',
      sql`jsonb_typeof(${t.changes}) = 'array'`,
    ),
  ],
)

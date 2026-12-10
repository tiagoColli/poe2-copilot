import { sql } from 'drizzle-orm'
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { users } from './users.ts'

/** The shape of an eval case id: lowercase, digits, and `.` `_` `:` `-`, at most 64 characters. */
export const CASE_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/

/**
 * A copy of an answer a user reported, kept for the developers. The row points
 * at the conversation and message by plain ids with no foreign key: the copy
 * outlives the retention purge and the conversation. It goes with its user.
 */
export const messageReports = pgTable(
  'message_reports',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid().notNull(),
    messageId: uuid().notNull(),
    comment: text(),
    /** The copy, versioned: the answer, the path up to it, the session block, loaded skills and tool data. */
    snapshot: jsonb().$type<unknown>().notNull(),
    /** The eval case this report was turned into, set by hand. */
    evalCaseId: text(),
    evalMarkedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  t => [
    unique().on(t.userId, t.messageId),
    index().on(t.createdAt),
    check(
      'message_reports_snapshot_check',
      sql`jsonb_typeof(${t.snapshot}) = 'object'`,
    ),
    check(
      'message_reports_eval_case_id_check',
      sql`${t.evalCaseId} is null or ${t.evalCaseId} ~ ${sql.raw(`'${CASE_ID_PATTERN.source}'`)}`,
    ),
  ],
)

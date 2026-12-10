import { check, index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { oneOf } from './checks.ts'
import { messages } from './conversations.ts'
import { users } from './users.ts'

export const FEEDBACK_RATINGS = ['up', 'down'] as const
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number]

/** A thumbs up or down on an answer; a report is its own table. */
export const messageFeedback = pgTable(
  'message_feedback',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid()
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    rating: text().$type<FeedbackRating>().notNull(),
    ...timestamps,
  },
  t => [
    unique().on(t.userId, t.messageId),
    index().on(t.messageId),
    check('message_feedback_rating_check', oneOf(t.rating, FEEDBACK_RATINGS)),
  ],
)

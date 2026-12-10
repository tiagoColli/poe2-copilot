import { z } from 'zod'

export const MESSAGE_STATUSES = [
  'streaming',
  'complete',
  'stopped',
  'error',
  'interrupted',
] as const

export type MessageStatus = (typeof MESSAGE_STATUSES)[number]

export const messageStatusSchema = z.enum(MESSAGE_STATUSES)

/** The data of a `data-turn-error` part: why a turn ended in an error. */
export const turnErrorSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().max(2000),
})

/** One conversation in the list. */
export const conversationItemSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})

export type ConversationItem = z.infer<typeof conversationItemSchema>

/** A message of a path, as the read routes answer it. */
export const pathMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  status: messageStatusSchema,
  parts: z.array(z.looseObject({ type: z.string() })),
  createdAt: z.iso.datetime(),
})

export type PathMessage = z.infer<typeof pathMessageSchema>

/** A conversation read along its current path. */
export const conversationReadSchema = z.object({
  conversation: conversationItemSchema,
  path: z.array(pathMessageSchema),
  problems: z.array(z.object({ messageId: z.string(), reason: z.string() })),
  archived: z.boolean(),
  summary: z.string().nullable(),
})

export type ConversationRead = z.infer<typeof conversationReadSchema>

/** The conversation list. */
export const conversationListSchema = z.array(conversationItemSchema)

/** What the stop route answers. */
export const stopResultSchema = z.object({ stopped: z.boolean() })

/** The error body of the chat API; every field is optional. */
export const apiErrorSchema = z.looseObject({
  error: z.string().optional(),
  message: z.string().optional(),
})

/** The body of `POST /api/chat`; `maxChars` bounds the message text. */
export function chatSendBody(maxChars: number) {
  return z.strictObject({
    conversationId: z.string().min(1).max(100),
    message: z
      .strictObject({
        clientId: z.string().min(1).max(200),
        text: z
          .string()
          .max(maxChars)
          .refine(text => text.trim().length > 0, 'the text is empty'),
      })
      .optional(),
  })
}

/** The most characters of the comment on a report. */
export const REPORT_COMMENT_MAX_CHARS = 2000

export const feedbackRatingSchema = z.enum(['up', 'down'])

/** The body of the rating route. */
export const ratingBodySchema = z.strictObject({ rating: feedbackRatingSchema })

/** The body of the report route; the comment is optional. */
export const reportBodySchema = z.strictObject({
  comment: z.string().max(REPORT_COMMENT_MAX_CHARS).nullish(),
})

/** What the caller rated and reported in one conversation, by message id. */
export const feedbackStateSchema = z.object({
  ratings: z.record(z.string(), feedbackRatingSchema),
  reported: z.array(z.string()),
})

export type FeedbackState = z.infer<typeof feedbackStateSchema>

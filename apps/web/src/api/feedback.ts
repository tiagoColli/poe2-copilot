import { feedbackStateSchema, type FeedbackState } from '@poe2/shapes'
import { ApiFailure, SignedOut } from './conversations'

export type Rating = 'up' | 'down'

export const feedbackKey = (conversationId: string) =>
  ['feedback', conversationId] as const

const feedbackPath = (conversationId: string) =>
  `/api/conversations/${conversationId}/feedback`
const ratingPath = (conversationId: string, messageId: string) =>
  `/api/conversations/${conversationId}/messages/${messageId}/rating`
const reportPath = (conversationId: string, messageId: string) =>
  `/api/conversations/${conversationId}/messages/${messageId}/report`

async function call(
  path: string,
  method: string,
  body?: unknown,
): Promise<Response> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (response.status === 401) throw new SignedOut()
  if (!response.ok) throw new ApiFailure(response.status)
  return response
}

/** What the signed-in user rated and reported in one conversation. */
export async function readFeedback(
  conversationId: string,
): Promise<FeedbackState> {
  const response = await call(feedbackPath(conversationId), 'GET')
  const parsed = feedbackStateSchema.safeParse(
    await response.json().catch(() => null),
  )
  if (!parsed.success) throw new ApiFailure(response.status, 'bad_response')
  return parsed.data
}

export async function putRating(input: {
  conversationId: string
  messageId: string
  rating: Rating
}): Promise<void> {
  await call(ratingPath(input.conversationId, input.messageId), 'PUT', {
    rating: input.rating,
  })
}

export async function deleteRating(input: {
  conversationId: string
  messageId: string
}): Promise<void> {
  await call(ratingPath(input.conversationId, input.messageId), 'DELETE')
}

export async function sendReport(input: {
  conversationId: string
  messageId: string
  comment: string
}): Promise<void> {
  const comment = input.comment.trim()
  await call(
    reportPath(input.conversationId, input.messageId),
    'POST',
    comment === '' ? {} : { comment },
  )
}

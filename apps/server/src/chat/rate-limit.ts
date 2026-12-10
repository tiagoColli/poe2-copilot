import { ApiError } from './api.ts'
import type { ChatData } from './chat-data.ts'

const HOUR_MS = 3_600_000

/**
 * The messages-per-hour limit, counted from the database across all of the
 * user's conversations: the number of user messages after one hour ago. It
 * is the service's `beforeUserMessage` guard, which a repeat client id never
 * reaches. At the limit it answers 429 with the seconds until the oldest
 * counted message leaves the window. Concurrent sends can pass together: the
 * limit can be exceeded by the number of requests in flight.
 */
export function messageRateGuard({
  data,
  limit,
  now = () => new Date(),
}: {
  data: { messages: Pick<ChatData['messages'], 'countUserMessagesSince'> }
  limit: number
  now?: () => Date
}): () => Promise<void> {
  return async () => {
    const at = now()
    const { count, oldest } = await data.messages.countUserMessagesSince(
      new Date(at.getTime() - HOUR_MS),
    )
    if (count < limit) return
    const retryAfterSeconds =
      oldest === null
        ? 1
        : Math.max(
            1,
            Math.ceil((oldest.getTime() + HOUR_MS - at.getTime()) / 1000),
          )
    throw new ApiError(429, 'rate_limited', { retryAfterSeconds })
  }
}

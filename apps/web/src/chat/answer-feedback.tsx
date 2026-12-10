import type { FeedbackState } from '@poe2/shapes'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteRating,
  feedbackKey,
  putRating,
  readFeedback,
  sendReport,
  type Rating,
} from '@/api/feedback'
import { FeedbackButtons } from './ui/feedback-buttons'

const EMPTY: FeedbackState = { ratings: {}, reported: [] }

/** The rating and report state of one finished answer, read from and written to the server. */
export function AnswerFeedback({
  conversationId,
  messageId,
}: {
  conversationId: string
  messageId: string
}) {
  const client = useQueryClient()
  const key = feedbackKey(conversationId)
  const state = useQuery({
    queryKey: key,
    queryFn: () => readFeedback(conversationId),
  })
  const current = state.data ?? EMPTY

  const rate = useMutation({
    mutationFn: (next: Rating | undefined) =>
      next === undefined
        ? deleteRating({ conversationId, messageId })
        : putRating({ conversationId, messageId, rating: next }),
    onMutate: async next => {
      await client.cancelQueries({ queryKey: key })
      const before = client.getQueryData<FeedbackState>(key)
      const ratings = new Map(Object.entries(before?.ratings ?? {}))
      if (next === undefined) ratings.delete(messageId)
      else ratings.set(messageId, next)
      client.setQueryData<FeedbackState>(key, {
        reported: before?.reported ?? [],
        ratings: Object.fromEntries(ratings),
      })
      return { before }
    },
    onError: (_error, _next, context) => {
      client.setQueryData(key, context?.before)
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })

  return (
    <FeedbackButtons
      rating={current.ratings[messageId]}
      reported={current.reported.includes(messageId)}
      rateFailed={rate.isError}
      onRate={next => {
        rate.mutate(next)
      }}
      onSendReport={async comment => {
        await sendReport({ conversationId, messageId, comment })
        await client.invalidateQueries({ queryKey: key })
      }}
    />
  )
}

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { readConversation, type ConversationView } from '../api/conversations'
import { POLL_MAX_MS, POLL_MS } from './chat-settings'

export const conversationKey = (id: string) => ['conversation', id] as const
export const conversationsKey = ['conversations'] as const

function lastIsStreaming(view: ConversationView | undefined): boolean {
  const last = view?.messages.at(-1)
  return last?.role === 'assistant' && view?.statuses[last.id] === 'streaming'
}

/**
 * Reads a conversation. While its last answer is still being written (by
 * another tab or before a reload) it reads again every `POLL_MS`, for at most
 * `POLL_MAX_MS`.
 */
export function useConversation(id: string) {
  const [timedOut, setTimedOut] = useState(false)
  const query = useQuery({
    queryKey: conversationKey(id),
    queryFn: () => readConversation(id),
    refetchInterval: ({ state }) =>
      !timedOut && lastIsStreaming(state.data) ? POLL_MS : false,
  })
  const streaming = lastIsStreaming(query.data)

  // A new run of polling starts with a fresh clock.
  const [wasStreaming, setWasStreaming] = useState(streaming)
  if (streaming !== wasStreaming) {
    setWasStreaming(streaming)
    setTimedOut(false)
  }

  useEffect(() => {
    if (!streaming) return
    const timer = setTimeout(() => {
      setTimedOut(true)
    }, POLL_MAX_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [streaming])

  return {
    ...query,
    serverStreaming: streaming,
    pollTimedOut: streaming && timedOut,
  }
}

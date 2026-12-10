import { useChat } from '@ai-sdk/react'
import type { UIMessage } from 'ai'
import { useCallback, useRef, useState } from 'react'
import {
  ApiFailure,
  editMessage,
  regenerate,
  stopTurn,
} from '../api/conversations'
import { codeText } from './error-text'
import { createChatTransport } from './transport'

/**
 * One chat, keyed by conversation id (mount it with `key={id}`). The server
 * owns the turn: `onTurnEnd` is where the screen reads what was stored.
 */
export function useConversationChat({
  conversationId,
  initialMessages,
  onTurnEnd,
}: {
  conversationId: string
  initialMessages: UIMessage[]
  onTurnEnd: () => void
}) {
  const [fresh] = useState(() => new Set<string>())
  const [transport] = useState(() => createChatTransport(fresh))
  const sentText = useRef<string | undefined>(undefined)
  const [failedSend, setFailedSend] = useState<{ text: string } | undefined>()
  const chat = useChat({
    id: conversationId,
    messages: initialMessages,
    transport,
    onFinish: onTurnEnd,
    onError: () => {
      // Only a typed send gives its text back; a failed regenerate or edit has none.
      const text = sentText.current
      if (text !== undefined) setFailedSend({ text })
      onTurnEnd()
    },
  })
  const [actionError, setActionError] = useState<string | undefined>()
  const stopping = useRef(false)
  const rerunning = useRef(false)
  const { sendMessage, setMessages, stop: stopStream } = chat

  const send = useCallback(
    async (text: string) => {
      setActionError(undefined)
      sentText.current = text
      setFailedSend(undefined)
      const id = crypto.randomUUID()
      fresh.add(id)
      await sendMessage({ id, role: 'user', parts: [{ type: 'text', text }] })
    },
    [fresh, sendMessage],
  )

  const stop = useCallback(async () => {
    if (stopping.current) return
    stopping.current = true
    setActionError(undefined)
    try {
      const [stopped] = await Promise.allSettled([
        stopTurn(conversationId),
        stopStream(),
      ])
      if (stopped.status === 'rejected')
        setActionError('Could not stop the answer.')
    } finally {
      stopping.current = false
      onTurnEnd()
    }
  }, [conversationId, onTurnEnd, stopStream])

  const rerun = useCallback(
    async (call: () => ReturnType<typeof regenerate>) => {
      // A second click before the first has started the stream would ask the
      // server for a second sibling answer.
      if (rerunning.current) return
      rerunning.current = true
      setActionError(undefined)
      sentText.current = undefined
      setFailedSend(undefined)
      try {
        try {
          const view = await call()
          setMessages(view.messages)
        } catch (error) {
          setActionError(
            codeText(error instanceof ApiFailure ? error.code : undefined) ??
              'Could not do that.',
          )
          return
        }
        await sendMessage()
      } finally {
        rerunning.current = false
      }
    },
    [sendMessage, setMessages],
  )

  const regenerateAnswer = useCallback(
    (messageId: string) => rerun(() => regenerate(conversationId, messageId)),
    [conversationId, rerun],
  )

  const editUserMessage = useCallback(
    (messageId: string, text: string) =>
      rerun(() =>
        editMessage(conversationId, messageId, {
          clientId: crypto.randomUUID(),
          text,
        }),
      ),
    [conversationId, rerun],
  )

  return {
    messages: chat.messages,
    setMessages,
    status: chat.status,
    error: chat.error,
    actionError,
    send,
    /** The text of the request that just failed when it was a typed send; none after a regenerate or an edit. */
    /** Set when a typed send failed: the text to put back in the composer. */
    failedSend,
    stop,
    regenerate: regenerateAnswer,
    edit: editUserMessage,
  }
}

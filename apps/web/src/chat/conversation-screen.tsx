import { useQueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ToolCard } from '../cards/tool-card'
import { ApiFailure, type ConversationView } from '../api/conversations'
import { errorText } from './error-text'
import { shouldSuggestNewChat } from './new-chat-suggestion'
import { ArchivedNotice } from './ui/archived-notice'
import { AssistantMessage } from './ui/assistant-message'
import { Composer } from './ui/composer'
import { MessageList } from './ui/message-list'
import { NewChatBanner } from './ui/new-chat-banner'
import type { RenderOutput } from './ui/tool-call-row'
import { UserMessage } from './ui/user-message'
import { clip } from './clip'
import {
  conversationKey,
  conversationsKey,
  useConversation,
} from './use-conversation'
import { useConversationChat } from './use-conversation-chat'

export type ConversationScreenProps = {
  conversationId: string
  /** Sent once on mount: the text that started this conversation. */
  firstMessage?: string | undefined
  onFirstMessageSent?: (() => void) | undefined
  onNewChat: () => void
  /** The slot that draws a finished tool call's body. */
  renderOutput?: RenderOutput | undefined
  /** The slot beside Regenerate. */
  renderActions?: ((message: UIMessage) => ReactNode) | undefined
}

export function ConversationScreen(props: ConversationScreenProps) {
  const query = useConversation(props.conversationId)
  if (query.isPending) return <p className="p-4">Loading…</p>
  if (query.isError) {
    const gone = query.error instanceof ApiFailure && query.error.status === 404
    return (
      <p className="p-4" role="alert">
        {gone
          ? 'This conversation was not found. It may have been deleted.'
          : 'Could not load this conversation.'}{' '}
        {gone && (
          <a href="/" className="underline">
            Back to the list
          </a>
        )}
      </p>
    )
  }
  return (
    <ChatBody
      key={props.conversationId}
      {...props}
      view={query.data}
      pollTimedOut={query.pollTimedOut}
      serverStreaming={query.serverStreaming}
    />
  )
}

function ChatBody({
  conversationId,
  firstMessage,
  onFirstMessageSent,
  onNewChat,
  renderOutput,
  renderActions,
  view,
  pollTimedOut,
  serverStreaming,
}: ConversationScreenProps & {
  view: ConversationView
  pollTimedOut: boolean
  serverStreaming: boolean
}) {
  const client = useQueryClient()
  const [now] = useState(() => Date.now())
  const chat = useConversationChat({
    conversationId,
    initialMessages: view.messages,
    onTurnEnd: () => {
      void client.invalidateQueries({
        queryKey: conversationKey(conversationId),
      })
      void client.invalidateQueries({ queryKey: conversationsKey })
    },
  })
  const { send, setMessages } = chat
  const live = chat.status === 'submitted' || chat.status === 'streaming'

  const shown = useRef(view)
  useEffect(() => {
    if (view !== shown.current && !live) {
      shown.current = view
      setMessages(view.messages)
    }
  }, [view, live, setMessages])

  const sentFirst = useRef(false)
  useEffect(() => {
    if (firstMessage === undefined || sentFirst.current) return
    // StrictMode mounts, unmounts and mounts again; unmounting stops a request
    // already started, so the send waits until the mount is settled.
    const timer = setTimeout(() => {
      sentFirst.current = true
      void send(firstMessage)
      onFirstMessageSent?.()
    }, 0)
    return () => {
      clearTimeout(timer)
    }
  }, [firstMessage, onFirstMessageSent, send])

  const messages = chat.messages
  const lastIndex = messages.length - 1
  const drawCard: RenderOutput = part => <ToolCard part={part} now={now} />
  const lastUser = messages.findLast(message => message.role === 'user')
  const idle = !live && !serverStreaming
  const userTurns = messages.filter(message => message.role === 'user').length
  const suggest =
    !view.archived &&
    shouldSuggestNewChat({
      updatedAt: view.conversation.updatedAt,
      userTurns,
      now,
    })
  const failure = chat.error ? errorText(chat.error) : chat.actionError

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageList followKey={messages}>
        {messages.map((message, index) =>
          message.role === 'user' ? (
            <UserMessage
              key={message.id}
              message={message}
              onEdit={
                idle && !view.archived && message.id === lastUser?.id
                  ? text => void chat.edit(message.id, text)
                  : undefined
              }
            />
          ) : (
            <AssistantMessage
              key={message.id}
              message={message}
              status={view.statuses[message.id]}
              isStreaming={live && index === lastIndex}
              renderOutput={renderOutput ?? drawCard}
              onRegenerate={
                idle && !view.archived && index === lastIndex
                  ? () => void chat.regenerate(message.id)
                  : undefined
              }
              actions={renderActions?.(message)}
            />
          ),
        )}
        {failure !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {clip(failure)}
          </p>
        )}
        {pollTimedOut && (
          <p className="text-sm text-muted-foreground">
            This is taking longer than expected. Reload the page.
          </p>
        )}
      </MessageList>
      {view.archived ? (
        <ArchivedNotice summary={view.summary} onNewChat={onNewChat} />
      ) : (
        <>
          {suggest && <NewChatBanner onNewChat={onNewChat} />}
          <div className="border-t p-4">
            <Composer
              streaming={live}
              restore={chat.failedSend}
              onSend={text => {
                void chat.send(text)
              }}
              onStop={() => void chat.stop()}
            />
          </div>
        </>
      )}
    </div>
  )
}

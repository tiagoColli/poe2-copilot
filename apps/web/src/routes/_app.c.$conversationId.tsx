import {
  createFileRoute,
  useLocation,
  useNavigate,
} from '@tanstack/react-router'
import { useCallback } from 'react'
import { ConversationScreen } from '@/chat/conversation-screen'
import { AnswerFeedback } from '@/chat/answer-feedback'

export const Route = createFileRoute('/_app/c/$conversationId')({
  component: function ConversationRoute() {
    const { conversationId } = Route.useParams()
    const navigate = useNavigate()
    const state = useLocation({ select: location => location.state })
    const firstMessage = (state as { firstMessage?: unknown }).firstMessage
    const clearFirstMessage = useCallback(() => {
      void navigate({
        to: '/c/$conversationId',
        params: { conversationId },
        replace: true,
        state: {},
      })
    }, [navigate, conversationId])
    return (
      <ConversationScreen
        conversationId={conversationId}
        firstMessage={
          typeof firstMessage === 'string' ? firstMessage : undefined
        }
        onFirstMessageSent={clearFirstMessage}
        onNewChat={() => void navigate({ to: '/' })}
        renderActions={message => (
          <AnswerFeedback
            conversationId={conversationId}
            messageId={message.id}
          />
        )}
      />
    )
  },
})

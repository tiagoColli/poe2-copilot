import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { createConversation } from '@/api/conversations'
import { NewChatScreen } from '@/chat/new-chat-screen'
import { conversationsKey } from '@/chat/use-conversation'

export const Route = createFileRoute('/_app/')({
  component: function NewChatRoute() {
    const navigate = useNavigate()
    const client = useQueryClient()
    return (
      <NewChatScreen
        onFirstMessage={async text => {
          const created = await createConversation()
          await client.invalidateQueries({ queryKey: conversationsKey })
          const state = { firstMessage: text }
          await navigate({
            to: '/c/$conversationId',
            params: { conversationId: created.id },
            // HistoryState cannot be augmented from this package
            state: state as never,
          })
        }}
      />
    )
  },
})

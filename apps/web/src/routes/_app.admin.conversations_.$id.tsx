import { createFileRoute } from '@tanstack/react-router'
import { ConversationDetail } from '@/pages/admin/conversation-detail'

export const Route = createFileRoute('/_app/admin/conversations_/$id')({
  component: function AdminConversationRoute() {
    const { id } = Route.useParams()
    return <ConversationDetail id={id} />
  },
})

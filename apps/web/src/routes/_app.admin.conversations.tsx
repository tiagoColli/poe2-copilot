import { createFileRoute } from '@tanstack/react-router'
import { ConversationsList } from '@/pages/admin/conversations-list'

export const Route = createFileRoute('/_app/admin/conversations')({
  component: ConversationsList,
})

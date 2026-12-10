import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '@/pages/admin/usage'

export const Route = createFileRoute('/_app/admin/usage')({
  component: UsagePage,
})

import { createFileRoute } from '@tanstack/react-router'
import { PeoplePage } from '@/pages/admin/people'

export const Route = createFileRoute('/_app/admin/people')({
  component: PeoplePage,
})

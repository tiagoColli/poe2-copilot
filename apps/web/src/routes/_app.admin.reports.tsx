import { createFileRoute } from '@tanstack/react-router'
import { ReportsPage } from '@/pages/admin/reports'

export const Route = createFileRoute('/_app/admin/reports')({
  component: ReportsPage,
})

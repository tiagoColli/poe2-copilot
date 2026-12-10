import { createFileRoute } from '@tanstack/react-router'
import { ReportDetail } from '@/pages/admin/reports'

export const Route = createFileRoute('/_app/admin/reports_/$id')({
  component: function AdminReportRoute() {
    const { id } = Route.useParams()
    return <ReportDetail id={id} />
  },
})

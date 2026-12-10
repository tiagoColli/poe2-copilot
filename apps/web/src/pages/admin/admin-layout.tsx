import { useQuery } from '@tanstack/react-query'
import { Link, Outlet } from '@tanstack/react-router'
import { adminKeys, readSessionRole } from '@/api/admin'

const TABS = [
  { to: '/admin/conversations', label: 'Conversations' },
  { to: '/admin/reports', label: 'Reports' },
  { to: '/admin/usage', label: 'Usage' },
  { to: '/admin/people', label: 'People' },
] as const

/**
 * The Admin section: its four pages under one set of tabs. Whether the person
 * is an admin is read here only so a member never sees the admin chrome; the
 * server refuses every admin call itself and is the only real gate.
 */
export function AdminLayout() {
  const role = useQuery({ queryKey: adminKeys.role, queryFn: readSessionRole })
  if (role.isPending) return null
  if (role.data !== 'admin') {
    return (
      <p role="alert" className="p-6 text-destructive">
        Not allowed
      </p>
    )
  }
  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-auto p-6">
      <nav aria-label="Admin" className="flex gap-4 border-b pb-2 text-sm">
        {TABS.map(tab => (
          <Link
            key={tab.to}
            to={tab.to}
            className="underline-offset-4 hover:underline [&.active]:font-semibold"
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      <Outlet />
    </div>
  )
}

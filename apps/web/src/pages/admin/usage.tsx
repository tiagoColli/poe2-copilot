import { useQuery } from '@tanstack/react-query'
import { adminKeys, listAdminUsers, readAdminUsage } from '@/api/admin'
import { formatUsd, formatWhen } from './format'
import { AdminError } from './not-allowed'

/** Spend today and this month, per person and in total, with the caps and when they reset. */
export function UsagePage() {
  const usage = useQuery({ queryKey: adminKeys.usage, queryFn: readAdminUsage })
  const users = useQuery({ queryKey: adminKeys.users, queryFn: listAdminUsers })
  const names = new Map(
    (users.data ?? []).map(user => [user.id, user.name || user.email]),
  )
  const data = usage.data
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Usage</h1>
      {usage.isError ? <AdminError error={usage.error} what="usage" /> : null}
      {data === undefined ? null : (
        <>
          <p className="text-sm">
            Daily cap{' '}
            {data.dailyCap === null ? 'none' : formatUsd(data.dailyCap)}, resets{' '}
            {formatWhen(data.dayResetsAt)}. Monthly cap{' '}
            {data.monthlyCap === null ? 'none' : formatUsd(data.monthlyCap)},
            resets {formatWhen(data.monthResetsAt)}.
          </p>
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Today</th>
                <th scope="col">This month</th>
              </tr>
            </thead>
            <tbody>
              {data.users.map(row => (
                <tr key={row.userId}>
                  <th scope="row" className="font-normal">
                    {names.get(row.userId) ?? row.userId}
                  </th>
                  <td>{formatUsd(row.spentToday)}</td>
                  <td>{formatUsd(row.spentMonth)}</td>
                </tr>
              ))}
              <tr>
                <th scope="row" className="font-normal">
                  Deleted users and background jobs
                </th>
                <td>{formatUsd(data.unattributed.spentToday)}</td>
                <td>{formatUsd(data.unattributed.spentMonth)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td>{formatUsd(data.total.spentToday)}</td>
                <td>{formatUsd(data.total.spentMonth)}</td>
              </tr>
            </tfoot>
          </table>
        </>
      )}
    </section>
  )
}

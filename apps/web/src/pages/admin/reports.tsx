import type { AdminReportDetail } from '@poe2/shapes'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { adminKeys, listAdminReports, readAdminReport } from '@/api/admin'
import { Button } from '@/components/ui/button'
import { formatWhen } from './format'
import { AdminError } from './not-allowed'

/** The reports users sent, newest first. */
export function ReportsPage() {
  const list = useInfiniteQuery({
    queryKey: adminKeys.reports,
    queryFn: ({ pageParam }) => listAdminReports({ cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.next ?? undefined,
  })
  const items = list.data?.pages.flatMap(page => page.items) ?? []
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Reports</h1>
      {list.isError ? <AdminError error={list.error} what="reports" /> : null}
      {list.isSuccess && items.length === 0 ? <p>No reports yet.</p> : null}
      <ul className="flex flex-col gap-2">
        {items.map(item => (
          <li key={item.id} className="flex flex-col gap-1 rounded border p-3">
            <a className="underline" href={`/admin/reports/${item.id}`}>
              {item.userEmail ?? item.userId} · {formatWhen(item.createdAt)}
            </a>
            {item.damaged ? (
              <span className="text-destructive text-xs">
                The stored copy is damaged.
              </span>
            ) : null}
            {item.comment === null ? null : (
              <span className="text-sm whitespace-pre-wrap">
                {item.comment}
              </span>
            )}
            {item.evalCaseId === null ? null : (
              <span className="text-muted-foreground text-xs">
                Eval case: {item.evalCaseId}
              </span>
            )}
          </li>
        ))}
      </ul>
      {list.hasNextPage ? (
        <Button
          variant="outline"
          disabled={list.isFetchingNextPage}
          onClick={() => {
            void list.fetchNextPage()
          }}
        >
          Load more
        </Button>
      ) : null}
    </section>
  )
}

function partText(part: { type: string; [key: string]: unknown }): string {
  return part.type === 'text' && typeof part['text'] === 'string'
    ? part['text']
    : `[${part.type}]`
}

function Json({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function Report({ report }: { report: AdminReportDetail }) {
  const { copy } = report
  return (
    <>
      <p className="text-muted-foreground text-sm">
        {report.userEmail ?? report.userId} · {formatWhen(report.createdAt)}
      </p>
      <h2 className="font-medium">Comment</h2>
      <pre className="text-sm whitespace-pre-wrap">
        {report.comment ?? '(none)'}
      </pre>
      <p className="text-sm">
        Eval case:{' '}
        {report.evalCaseId === null
          ? 'not marked'
          : `${report.evalCaseId}${report.evalMarkedAt === null ? '' : ` (${formatWhen(report.evalMarkedAt)})`}`}
      </p>
      {copy === null ? (
        <p role="alert" className="text-destructive">
          The stored copy is damaged and is not shown.
        </p>
      ) : (
        <>
          <h2 className="font-medium">Answer</h2>
          <pre className="text-sm whitespace-pre-wrap">
            {copy.answer.parts.map(partText).join('\n')}
          </pre>
          <h2 className="font-medium">Path up to the answer</h2>
          <ol className="flex flex-col gap-2">
            {copy.path.map(message => (
              <li key={message.id}>
                <p className="text-xs font-medium">{message.role}</p>
                <pre className="text-sm whitespace-pre-wrap">
                  {message.parts.map(partText).join('\n')}
                </pre>
              </li>
            ))}
          </ol>
          {copy.pathProblems.length > 0 ? (
            <p className="text-destructive text-sm">
              {copy.pathProblems.length} path message(s) could not be read and
              are missing.
            </p>
          ) : null}
          <h2 className="font-medium">Tool data</h2>
          {copy.toolCalls.map(call => (
            <details key={call.toolCallId}>
              <summary className="text-sm">
                {call.name} · {call.status}
              </summary>
              <Json value={{ input: call.arguments, result: call.result }} />
            </details>
          ))}
          <h2 className="font-medium">Loaded skills</h2>
          <p className="text-sm">
            {copy.loadedSkills.length === 0
              ? '(none)'
              : copy.loadedSkills.join(', ')}
          </p>
          <h2 className="font-medium">Session block</h2>
          <pre className="text-sm whitespace-pre-wrap">
            {copy.sessionBlock ?? '(none)'}
          </pre>
        </>
      )}
    </>
  )
}

/** One report, opened from its stored copy. */
export function ReportDetail({ id }: { id: string }) {
  const report = useQuery({
    queryKey: adminKeys.report(id),
    queryFn: () => readAdminReport(id),
  })
  return (
    <section className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold">Report</h1>
      {report.isError ? (
        <AdminError error={report.error} what="this report" />
      ) : null}
      {report.isSuccess ? <Report report={report.data} /> : null}
    </section>
  )
}

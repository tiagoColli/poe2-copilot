import type {
  AdminConversationDetail,
  AdminModelCall,
  AdminToolCall,
} from '@poe2/shapes'
import { useQuery } from '@tanstack/react-query'
import { adminKeys, readAdminConversation } from '@/api/admin'
import { formatUsd, formatWhen } from './format'
import { AdminError } from './not-allowed'

function costText(call: AdminModelCall): string {
  return call.cost === null ? 'pending' : formatUsd(call.cost)
}

function Json({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

function ModelCalls({ calls }: { calls: AdminModelCall[] }) {
  if (calls.length === 0) return null
  return (
    <ul className="flex flex-col gap-1 text-xs" aria-label="Model calls">
      {calls.map(call => (
        <li key={call.id}>
          {call.purpose} · {call.model}
          {call.provider === null ? '' : ` (${call.provider})`} · prompt{' '}
          {call.inputTokens ?? '?'} tokens · out {call.outputTokens ?? '?'} ·
          cost {costText(call)}
          {call.ended === null ? '' : ` · ${call.ended}`}
        </li>
      ))}
    </ul>
  )
}

function ToolCalls({ calls }: { calls: AdminToolCall[] }) {
  if (calls.length === 0) return null
  return (
    <ul className="flex flex-col gap-2" aria-label="Tool calls">
      {calls.map(call => (
        <li key={call.id} className="text-xs">
          <details>
            <summary>
              {call.name} · {call.status}
              {call.durationMs === null
                ? ''
                : ` · ${String(call.durationMs)} ms`}
            </summary>
            <p className="font-medium">Input</p>
            <Json value={call.arguments} />
            <p className="font-medium">Result</p>
            <Json value={call.result} />
            {call.origins.length > 0 ? (
              <>
                <p className="font-medium">Origins</p>
                <Json value={call.origins} />
              </>
            ) : null}
          </details>
        </li>
      ))}
    </ul>
  )
}

function partText(part: { type: string; [key: string]: unknown }): string {
  if (part.type === 'text' && typeof part['text'] === 'string') {
    return part['text']
  }
  return `[${part.type}]`
}

function Detail({ detail }: { detail: AdminConversationDetail }) {
  const { conversation } = detail
  const unattached = detail.modelCalls.filter(call => call.messageId === null)
  return (
    <>
      <p className="text-muted-foreground text-sm">
        {conversation.userName ?? conversation.userEmail ?? conversation.userId}
        {' · '}
        {formatWhen(conversation.updatedAt)}
        {' · total '}
        {formatUsd(detail.cost.total)}
        {detail.cost.pending > 0
          ? ` (${String(detail.cost.pending)} pending)`
          : ''}
      </p>
      {conversation.archived ? (
        <div className="rounded border p-3">
          <p className="font-medium">Archived</p>
          <p className="text-sm">
            The messages were deleted after the retention period.
          </p>
          {detail.summary === null ? null : (
            <pre className="text-sm whitespace-pre-wrap">{detail.summary}</pre>
          )}
        </div>
      ) : null}
      {detail.problems.length > 0 ? (
        <p role="alert" className="text-destructive text-sm">
          {detail.problems.length} stored message(s) could not be read.
        </p>
      ) : null}
      <ol className="flex flex-col gap-3">
        {detail.path.map(message => (
          <li
            key={message.id}
            className="flex flex-col gap-2 rounded border p-3"
          >
            <p className="text-xs font-medium">
              {message.role}
              {message.status === 'complete' ? '' : ` · ${message.status}`}
            </p>
            <pre className="text-sm whitespace-pre-wrap">
              {message.parts.map(partText).join('\n')}
            </pre>
            <details>
              <summary className="text-xs">Steps</summary>
              <ModelCalls
                calls={detail.modelCalls.filter(
                  call => call.messageId === message.id,
                )}
              />
              <ToolCalls
                calls={detail.toolCalls.filter(
                  call => call.messageId === message.id,
                )}
              />
            </details>
          </li>
        ))}
      </ol>
      {detail.otherVersions > 0 ? (
        <p className="text-muted-foreground text-xs">
          {detail.otherVersions} other version(s) of messages are stored.
        </p>
      ) : null}
      {unattached.length > 0 ? (
        <>
          <h2 className="font-medium">Other calls</h2>
          <ModelCalls calls={unattached} />
        </>
      ) : null}
    </>
  )
}

/** One conversation with every step. All stored text renders as plain text. */
export function ConversationDetail({ id }: { id: string }) {
  const detail = useQuery({
    queryKey: adminKeys.conversation(id),
    queryFn: () => readAdminConversation(id),
  })
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">
        {detail.data?.conversation.title ?? 'Conversation'}
      </h1>
      {detail.isError ? (
        <AdminError error={detail.error} what="this conversation" />
      ) : null}
      {detail.isSuccess ? <Detail detail={detail.data} /> : null}
    </section>
  )
}

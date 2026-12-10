import type { MessageStatus } from '@poe2/shapes'

const LABELS: Partial<Record<MessageStatus, string>> = {
  streaming: 'Answering…',
  interrupted: 'Interrupted',
  stopped: 'Stopped',
  error: 'This answer failed',
}

/** Says how an answer ended; a complete answer has no marker. */
export function StatusMarker({
  status,
}: {
  status: MessageStatus | undefined
}) {
  const label = status === undefined ? undefined : LABELS[status]
  if (label === undefined) return null
  return (
    <p className="text-xs text-muted-foreground" data-testid="status-marker">
      {label}
    </p>
  )
}

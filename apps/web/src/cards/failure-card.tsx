import { clip } from '../chat/clip'

/** A failed call: the name and the safe message, never its input. */
export function FailureCard({
  name,
  errorText,
}: {
  name: string
  errorText: string
}) {
  return (
    <div className="flex flex-col gap-1" data-testid="failure-card">
      <p className="text-sm font-medium text-destructive">Tool failed</p>
      <p className="font-mono text-xs">{name}</p>
      <p className="text-sm">{clip(errorText)}</p>
    </div>
  )
}

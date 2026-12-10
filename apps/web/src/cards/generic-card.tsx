import { originsSchema } from '@poe2/shapes'
import { OriginList } from './origin-list'

export const JSON_CLIP = 4000

function jsonOf(value: unknown): { text: string; truncated: boolean } {
  const text = value === undefined ? '' : JSON.stringify(value, null, 2)
  return text.length > JSON_CLIP
    ? { text: text.slice(0, JSON_CLIP), truncated: true }
    : { text, truncated: false }
}

/** Any tool result: its name, its sources when it has them, and its data as text. */
export function GenericCard({
  name,
  output,
  now,
  note,
}: {
  name: string
  output: unknown
  now: number
  note?: string
}) {
  const origins = originsSchema.safeParse(
    typeof output === 'object' && output !== null
      ? (output as { origins?: unknown }).origins
      : undefined,
  )
  const { text, truncated } = jsonOf(output)
  return (
    <div className="flex flex-col gap-2" data-testid="generic-card">
      <p className="font-mono text-sm">{name}</p>
      {note !== undefined && <p className="text-xs">{note}</p>}
      {origins.success ? (
        <OriginList origins={origins.data} now={now} />
      ) : (
        <p className="text-xs text-muted-foreground">
          No source information in this result
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-xs">Raw result</summary>
        <pre className="overflow-x-auto text-xs whitespace-pre-wrap">
          {text}
        </pre>
        {truncated && <p className="text-xs">truncated</p>}
      </details>
    </div>
  )
}

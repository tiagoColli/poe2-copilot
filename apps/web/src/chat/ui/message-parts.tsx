import type { UIMessage } from 'ai'
import { pastedItemDataSchema, turnErrorSchema } from '@poe2/shapes'
import { SafeMarkdown } from '../../markdown/safe-markdown'
import { clip } from '../clip'
import { isToolPart, ToolCallRow, type RenderOutput } from './tool-call-row'

type Part = UIMessage['parts'][number]

function dataOf(part: Part): unknown {
  return (part as { data?: unknown }).data
}

function PastedItem({ part }: { part: Part }) {
  const parsed = pastedItemDataSchema.safeParse(dataOf(part))
  if (!parsed.success) return null
  return (
    <pre
      className="overflow-x-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap"
      data-testid="pasted-item"
    >
      {parsed.data.text}
    </pre>
  )
}

function TurnError({ part }: { part: Part }) {
  const parsed = turnErrorSchema.safeParse(dataOf(part))
  if (!parsed.success) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {clip(parsed.data.message)}
    </p>
  )
}

/**
 * Renders only the part kinds the screen knows. Anything else the model or
 * the server stored renders nothing.
 */
export function MessageParts({
  message,
  renderOutput,
  markdown,
  isStreaming = false,
}: {
  message: Pick<UIMessage, 'id' | 'role' | 'parts'>
  renderOutput?: RenderOutput
  /** Assistant text is markdown; a user's text is plain. */
  markdown: boolean
  isStreaming?: boolean
}) {
  return (
    <>
      {message.parts.map((part, index) => {
        const key = `${message.id}:${String(index)}`
        if (part.type === 'text') {
          return markdown ? (
            <SafeMarkdown key={key} isAnimating={isStreaming}>
              {part.text}
            </SafeMarkdown>
          ) : (
            <p key={key} className="whitespace-pre-wrap">
              {part.text}
            </p>
          )
        }
        if (isToolPart(part)) {
          return (
            <ToolCallRow
              key={key}
              part={part}
              {...(renderOutput && { renderOutput })}
            />
          )
        }
        if (part.type === 'data-pasted-item')
          return <PastedItem key={key} part={part} />
        if (part.type === 'data-turn-error')
          return <TurnError key={key} part={part} />
        return null
      })}
    </>
  )
}

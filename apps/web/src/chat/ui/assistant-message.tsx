import type { MessageStatus } from '@poe2/shapes'
import type { UIMessage } from 'ai'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { MessageParts } from './message-parts'
import { StatusMarker } from './status-marker'
import type { RenderOutput } from './tool-call-row'

export function AssistantMessage({
  message,
  status,
  isStreaming = false,
  renderOutput,
  onRegenerate,
  actions,
}: {
  message: UIMessage
  status?: MessageStatus | undefined
  isStreaming?: boolean
  renderOutput?: RenderOutput
  /** Present on the last answer only. */
  onRegenerate?: (() => void) | undefined
  /** A slot beside Regenerate for a finished answer. */
  actions?: ReactNode
}) {
  const finished = !isStreaming && status !== 'streaming'
  return (
    <article
      className="flex flex-col gap-2 self-start"
      data-role="assistant"
      aria-label="Assistant message"
    >
      <MessageParts
        message={message}
        markdown
        isStreaming={isStreaming}
        {...(renderOutput && { renderOutput })}
      />
      <StatusMarker status={isStreaming ? 'streaming' : status} />
      {finished && (onRegenerate || actions) && (
        <div className="flex items-center gap-2">
          {onRegenerate && (
            <Button variant="ghost" size="sm" onClick={onRegenerate}>
              Regenerate
            </Button>
          )}
          {actions}
        </div>
      )}
    </article>
  )
}

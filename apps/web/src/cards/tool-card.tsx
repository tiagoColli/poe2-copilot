import { getToolName } from 'ai'
import type { ToolPart } from '../chat/ui/tool-call-row'
import { CardBoundary } from './card-boundary'
import { FailureCard } from './failure-card'
import { GenericCard } from './generic-card'
import './register'
import { cardFor } from './registry'

/**
 * The body of a finished tool call. A stored part always draws: a result that
 * no longer matches its card falls back to the generic one.
 */
export function ToolCard({ part, now }: { part: ToolPart; now: number }) {
  const name = getToolName(part)
  if (part.state === 'output-error') {
    return <FailureCard name={name} errorText={part.errorText} />
  }
  if (part.state !== 'output-available') return null
  const entry = cardFor(name)
  if (entry === undefined) {
    return <GenericCard name={name} output={part.output} now={now} />
  }
  const parsed = entry.parse(part.output)
  if (!parsed.success) {
    return (
      <GenericCard
        name={name}
        output={part.output}
        now={now}
        note="This result no longer matches its card."
      />
    )
  }
  return (
    <CardBoundary
      fallback={
        <GenericCard
          name={name}
          output={part.output}
          now={now}
          note="This result could not be drawn as a card."
        />
      }
    >
      <entry.Card output={parsed.data} now={now} />
    </CardBoundary>
  )
}

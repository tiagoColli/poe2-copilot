import type { MessageStatus } from '@poe2/shapes'
import type { UIMessage } from 'ai'
import type { StopReason } from './turn-control.ts'
import type { TurnResult } from './run-turn.ts'

type Part = UIMessage['parts'][number]

/**
 * The status a turn's answer is stored with. The loop already maps every
 * outcome; only a stop that was not the user's changes: a shutdown or a
 * deleted user leaves the answer `interrupted`, not `stopped`.
 */
export function finalStatus(
  result: Pick<TurnResult, 'status'>,
  stopReason: StopReason | undefined,
): MessageStatus {
  if (
    result.status === 'stopped' &&
    (stopReason === 'shutdown' || stopReason === 'user_deleted')
  ) {
    return 'interrupted'
  }
  return result.status
}

function isTool(part: Part): boolean {
  return part.type.startsWith('tool-') || part.type === 'dynamic-tool'
}

function stateOf(part: Part): string | undefined {
  return 'state' in part && typeof part.state === 'string'
    ? part.state
    : undefined
}

/**
 * What may be stored of an unfinished or stopped message: tool calls with no
 * result are dropped (a call without a result must never reach the model), a
 * text still streaming is kept as done, and a message left with nothing but
 * step markers keeps no parts.
 */
export function normalizeParts(parts: readonly Part[]): Part[] {
  const kept = parts.flatMap((part): Part[] => {
    if (isTool(part)) {
      const state = stateOf(part)
      return state === 'output-available' || state === 'output-error'
        ? [part]
        : []
    }
    if (part.type === 'text' && 'state' in part && part.state === 'streaming') {
      return [{ ...part, state: 'done' }]
    }
    return [part]
  })
  return kept.every(part => part.type === 'step-start') ? [] : kept
}

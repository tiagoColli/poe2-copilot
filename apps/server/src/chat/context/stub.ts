import { originsSchema, type Origin } from '@poe2/shapes'
import type { ModelMessage, ToolResultPart, UIMessage } from 'ai'

/** Completed turns between stub cutoffs, so the cached prompt prefix holds still for a few turns. */
export const STUB_STEP = 3

const NOTE =
  'The older result was removed to save space; call the tool again for current data.'

/** The origins of every finished tool call of the stored messages, by tool call id. */
export function originsByCallId(
  messages: readonly Pick<UIMessage, 'parts'>[],
): Map<string, Origin[]> {
  const byId = new Map<string, Origin[]>()
  for (const message of messages) {
    for (const part of message.parts) {
      if (!part.type.startsWith('tool-') && part.type !== 'dynamic-tool') {
        continue
      }
      const tool = part as {
        toolCallId?: unknown
        state?: unknown
        output?: unknown
      }
      if (tool.state !== 'output-available') continue
      if (typeof tool.toolCallId !== 'string') continue
      if (typeof tool.output !== 'object' || tool.output === null) continue
      const parsed = originsSchema.safeParse(
        (tool.output as { origins?: unknown }).origins,
      )
      if (parsed.success) byId.set(tool.toolCallId, parsed.data)
    }
  }
  return byId
}

/**
 * Turns up to this number are stubbed. "Completed turns" never counts the new
 * user message: with 12 user messages and the 12th new, 11 are completed and
 * the last 6 of them (6..11) are never stubbed.
 */
export function stubCutoff(
  completed: number,
  keepTurns: number,
  step: number,
): number {
  if (completed <= keepTurns) return 0
  return Math.floor((completed - keepTurns) / step) * step
}

export type StubOptions = {
  keepTurns: number
  step: number
  origins: ReadonlyMap<string, readonly Origin[]>
  /** User turns that came before the first message given (a folded part): turn numbers are the path's. */
  turnOffset?: number
}

function stubOf(
  part: ToolResultPart,
  origins: readonly Origin[],
): ToolResultPart {
  return {
    ...part,
    output: {
      type: 'json',
      value: {
        stub: true,
        tool: part.toolName,
        id: part.toolCallId,
        origins: origins.map(o => ({
          source: o.source,
          time: o.fetchedAt ?? o.importedAt ?? '',
        })),
        note: NOTE,
      },
    },
  }
}

/**
 * Replaces an old sourced tool result with a stub that keeps its id, tool,
 * sources and fetch times. Only results whose call id has origins are stubbed
 * (not skill bodies, not errors). The input is not changed.
 */
export function stubOldToolResults(
  messages: readonly ModelMessage[],
  { keepTurns, step, origins, turnOffset = 0 }: StubOptions,
): ModelMessage[] {
  const users = messages.filter(m => m.role === 'user').length
  const completed =
    turnOffset + users - (messages.at(-1)?.role === 'user' ? 1 : 0)
  const cutoff = stubCutoff(completed, keepTurns, step)
  if (cutoff === 0) return [...messages]

  let turn = turnOffset
  return messages.map(message => {
    if (message.role === 'user') turn += 1
    if (message.role !== 'tool' || turn > cutoff) return message
    const content = message.content.map(part => {
      if (part.type !== 'tool-result') return part
      if (part.output.type !== 'json' && part.output.type !== 'text') {
        return part
      }
      const found = origins.get(part.toolCallId)
      if (found === undefined) return part
      return stubOf(part, found)
    })
    return content.some((part, i) => part !== message.content[i])
      ? { ...message, content }
      : message
  })
}

import { chatSettingsSchema, parseConfig } from '@poe2/core'
import type { ModelMessage, UIMessage } from 'ai'
import { createCompactionAttempts } from './prepare-turn.ts'

export const T0 = '2026-12-09T10:00:00Z'

export type ExchangeOptions = {
  /** Tool calls in the answer, each with a result carrying one origin. */
  tools?: number
  /** Characters of each result's body. */
  size?: number
  origins?: boolean
  answer?: string
}

/** One turn as stored: a user message and its answer, with sourced tool results. */
export function exchange(
  n: number,
  { tools = 1, size = 20, origins = true, answer }: ExchangeOptions = {},
): UIMessage[] {
  const toolParts = Array.from({ length: tools }, (_, k) => ({
    type: 'tool-kb_search' as const,
    toolCallId: `toolu_turn${String(n).padStart(3, '0')}call${String(k)}abcdefgh`,
    state: 'output-available' as const,
    input: { query: `question ${String(n)}` },
    output: {
      body: 'b'.repeat(size),
      ...(origins && { origins: [{ source: 'poe.ninja', fetchedAt: T0 }] }),
    },
  }))
  return [
    {
      id: `u${String(n)}`,
      role: 'user',
      parts: [{ type: 'text', text: `question ${String(n)}` }],
    },
    {
      id: `a${String(n)}`,
      role: 'assistant',
      parts: [
        ...toolParts,
        { type: 'text', text: answer ?? `answer ${String(n)}` },
      ],
    },
  ]
}

/** `count` completed turns and, when `withNew`, a new user message last. */
export function conversation(
  count: number,
  options: ExchangeOptions & { withNew?: boolean } = {},
): UIMessage[] {
  const { withNew = true, ...rest } = options
  const turns = Array.from({ length: count }, (_, i) =>
    exchange(i + 1, rest),
  ).flat()
  if (!withNew) return turns
  return [
    ...turns,
    {
      id: `u${String(count + 1)}`,
      role: 'user',
      parts: [{ type: 'text', text: `question ${String(count + 1)}` }],
    },
  ]
}

/** Every tool result of a model history, by call id, as the model reads it. */
export function toolOutputs(history: readonly ModelMessage[]) {
  const outputs = new Map<string, unknown>()
  for (const message of history) {
    if (message.role !== 'tool') continue
    for (const part of message.content) {
      if (part.type === 'tool-result') outputs.set(part.toolCallId, part.output)
    }
  }
  return outputs
}

/** The `compaction` dependency of a turn, with the default settings. */
export function testCompaction() {
  return {
    settings: parseConfig(chatSettingsSchema, {}),
    attempts: createCompactionAttempts(),
  }
}

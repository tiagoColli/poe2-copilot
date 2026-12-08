/** The JSON chunks of a raw OpenRouter SSE body, without comments and `[DONE]`. */
export function sseChunks(raw: string): Record<string, unknown>[] {
  const chunks: Record<string, unknown>[] = []
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue
    const data = line.slice('data: '.length).trim()
    if (data === '[DONE]') continue
    try {
      chunks.push(JSON.parse(data) as Record<string, unknown>)
    } catch {
      // a cut-short stream can end inside a line
    }
  }
  return chunks
}

type ToolCallDelta = {
  index: number
  function?: { name?: string; arguments?: string }
}

type Choice = { delta?: { tool_calls?: ToolCallDelta[] } }

export type StreamedToolCall = {
  index: number
  name: string
  arguments: string
}

/** The tool-call argument strings as streamed, joined per call index. */
export function toolArguments(raw: string): StreamedToolCall[] {
  const byIndex = new Map<number, StreamedToolCall>()
  for (const chunk of sseChunks(raw)) {
    const choices = (chunk.choices ?? []) as Choice[]
    for (const call of choices[0]?.delta?.tool_calls ?? []) {
      const current = byIndex.get(call.index) ?? {
        index: call.index,
        name: '',
        arguments: '',
      }
      current.name += call.function?.name ?? ''
      current.arguments += call.function?.arguments ?? ''
      byIndex.set(call.index, current)
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

/** The generation id: the `id` of the first chunk. */
export function generationIdOf(raw: string): string | undefined {
  const id = sseChunks(raw)[0]?.id
  return typeof id === 'string' ? id : undefined
}

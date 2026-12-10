import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

export type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>
export type StreamPart =
  StreamResult['stream'] extends ReadableStream<infer P> ? P : never

export const usage = {
  inputTokens: { total: 10, noCache: 6, cacheRead: 4, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

export function openrouterMetadata(cost: number | null = 0.0001) {
  return {
    openrouter: {
      usage: cost === null ? {} : { cost },
      provider: 'Anthropic',
    },
  }
}

type Finish = Extract<StreamPart, { type: 'finish' }>['finishReason']['unified']

export function streamOf(parts: StreamPart[]): StreamResult {
  return { stream: simulateReadableStream({ chunks: parts }) }
}

/** The parts of a one-text streamed answer, naming its generation. */
export function textParts(
  id: string,
  text = 'Hello',
  { cost, reason = 'stop' }: { cost?: number | null; reason?: Finish } = {},
): StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'response-metadata', id, modelId: 'x/chat' },
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
    {
      type: 'finish',
      usage,
      finishReason: { unified: reason, raw: reason },
      providerMetadata: openrouterMetadata(cost),
    },
  ]
}

export function toolParts(id: string, callId: string): StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'response-metadata', id, modelId: 'x/chat' },
    { type: 'tool-input-start', id: callId, toolName: 'lookup' },
    { type: 'tool-input-delta', id: callId, delta: '{"q":"a"}' },
    { type: 'tool-input-end', id: callId },
    {
      type: 'tool-call',
      toolCallId: callId,
      toolName: 'lookup',
      input: '{"q":"a"}',
    },
    {
      type: 'finish',
      usage,
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      providerMetadata: openrouterMetadata(),
    },
  ]
}

export { MockLanguageModelV4 }

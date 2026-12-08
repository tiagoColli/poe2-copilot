import { isStepCount, simulateReadableStream, streamText, tool } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

// `@ai-sdk/provider` is not a direct dependency; take its types from the mock.
type LanguageModelV4StreamResult = Awaited<
  ReturnType<MockLanguageModelV4['doStream']>
>
type LanguageModelV4StreamPart =
  LanguageModelV4StreamResult['stream'] extends ReadableStream<infer P>
    ? P
    : never

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

function streamOf(
  chunks: LanguageModelV4StreamPart[],
): LanguageModelV4StreamResult {
  return { stream: simulateReadableStream({ chunks }) }
}

function streamedToolCall(
  id: string,
  input: object,
): LanguageModelV4StreamPart[] {
  const json = JSON.stringify(input)
  const half = Math.floor(json.length / 2)
  return [
    { type: 'tool-input-start', id, toolName: 'lookup' },
    { type: 'tool-input-delta', id, delta: json.slice(0, half) },
    { type: 'tool-input-delta', id, delta: json.slice(half) },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName: 'lookup', input: json },
  ]
}

const toolStep = (ids: string[]): LanguageModelV4StreamResult =>
  streamOf([
    { type: 'stream-start', warnings: [] },
    ...ids.flatMap(id => streamedToolCall(id, { query: `q-${id}` })),
    {
      type: 'finish',
      usage,
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
    },
  ])

const textStep = (text: string): LanguageModelV4StreamResult =>
  streamOf([
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
    { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } },
  ])

describe('MockLanguageModelV4', () => {
  it('scripts a streamed tool call, then a text answer, through streamText with stopWhen', async () => {
    const model = new MockLanguageModelV4({
      doStream: [toolStep(['c1']), textStep('The value is 10.')],
    })
    const inputs: unknown[] = []
    const result = streamText({
      model,
      prompt: 'look it up',
      stopWhen: isStepCount(5),
      tools: {
        lookup: tool({
          inputSchema: z.object({ query: z.string() }),
          execute: input => {
            inputs.push(input)
            return { value: 10 }
          },
        }),
      },
    })

    expect(await result.text).toBe('The value is 10.')
    expect(inputs).toEqual([{ query: 'q-c1' }])
    expect(model.doStreamCalls).toHaveLength(2)
  })

  it('runs at most 4 of 6 scripted tool calls at once', async () => {
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
    const model = new MockLanguageModelV4({
      doStream: [toolStep(ids), textStep('done')],
    })
    let running = 0
    let maxRunning = 0
    let runs = 0
    const result = streamText({
      model,
      prompt: 'six lookups',
      stopWhen: isStepCount(5),
      toolCallConcurrency: 4,
      tools: {
        lookup: tool({
          inputSchema: z.object({ query: z.string() }),
          execute: async () => {
            running += 1
            maxRunning = Math.max(maxRunning, running)
            await sleep(100)
            running -= 1
            runs += 1
            return { value: 1 }
          },
        }),
      },
    })

    expect(await result.text).toBe('done')
    expect(runs).toBe(6)
    expect(maxRunning).toBe(4)
  })
})

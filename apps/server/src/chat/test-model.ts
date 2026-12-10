import { createLogger, loadConfig } from '@poe2/core'
import type { SnapshotFileEntry } from '@poe2/core/http-snapshots'
import { createModelClient, type Bound, type ModelClient } from '@poe2/model'
import type { Sources } from '@poe2/sources'
import { APICallError, simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'

type Mock = MockLanguageModelV4
export type CallOptions = Parameters<Mock['doStream']>[0]
export type StreamResult = Awaited<ReturnType<Mock['doStream']>>
export type StreamPart =
  StreamResult['stream'] extends ReadableStream<infer P> ? P : never
type Finish = Extract<StreamPart, { type: 'finish' }>['finishReason']['unified']

/** One model call of a script: what the model answers to the n-th request. */
export type Step = (
  options: CallOptions,
  attempt: number,
) => StreamResult | Promise<StreamResult>

const usage = {
  inputTokens: { total: 10, noCache: 6, cacheRead: 4, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

let generation = 0

function finish(reason: Finish, raw: string): StreamPart {
  return {
    type: 'finish',
    usage,
    finishReason: { unified: reason, raw },
    providerMetadata: {
      openrouter: { usage: { cost: 0.0001 }, provider: 'Anthropic' },
    },
  }
}

function start(id: string): StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'response-metadata', id, modelId: 'x/chat' },
  ]
}

function text(value: string): StreamPart[] {
  return [
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: value },
    { type: 'text-end', id: 't1' },
  ]
}

function streamOf(parts: StreamPart[]): StreamResult {
  return { stream: simulateReadableStream({ chunks: parts }) }
}

function nextId(): string {
  generation += 1
  return `gen-${String(generation)}`
}

/** A model call that answers in text and stops. */
export function textStep(value: string, id = nextId()): Step {
  return () => streamOf([...start(id), ...text(value), finish('stop', 'stop')])
}

export type FakeCall = { name: string; input: unknown; id?: string }

/** A model call that asks for tools, optionally after reasoning. */
export function toolStep(
  calls: FakeCall[],
  { reasoning, id = nextId() }: { reasoning?: string; id?: string } = {},
): Step {
  return () => {
    const parts: StreamPart[] = start(id)
    if (reasoning !== undefined) {
      parts.push(
        { type: 'reasoning-start', id: 'r1' },
        { type: 'reasoning-delta', id: 'r1', delta: reasoning },
        { type: 'reasoning-end', id: 'r1' },
      )
    }
    calls.forEach((call, index) => {
      const callId = call.id ?? `call-${id}-${String(index)}`
      const input = JSON.stringify(call.input)
      parts.push(
        { type: 'tool-input-start', id: callId, toolName: call.name },
        { type: 'tool-input-delta', id: callId, delta: input },
        { type: 'tool-input-end', id: callId },
        {
          type: 'tool-call',
          toolCallId: callId,
          toolName: call.name,
          input,
        },
      )
    })
    parts.push(finish('tool-calls', 'tool_calls'))
    return streamOf(parts)
  }
}

/** The provider refuses before the first token, as OpenRouter does with a status code. */
export function errorBeforeStart(
  statusCode: number,
  isRetryable = false,
): Step {
  return () => {
    throw new APICallError({
      message: `provider said ${String(statusCode)} for a request with SENTINEL`,
      url: 'https://openrouter.ai/api/v1/chat/completions',
      requestBodyValues: { messages: [{ content: 'SENTINEL' }] },
      statusCode,
      isRetryable,
      ...(isRetryable && { responseHeaders: { 'retry-after-ms': '1' } }),
    })
  }
}

/** Some text, then an `error` chunk. */
export function midStreamError(before = 'Partial'): Step {
  const id = nextId()
  return () =>
    streamOf([
      ...start(id),
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: before },
      { type: 'error', error: new Error('upstream broke') },
      finish('error', 'error'),
    ])
}

/** Some text, then the stream ends with no `finish` chunk. */
export function cutStream(before = 'Partial'): Step {
  const id = nextId()
  return () =>
    streamOf([
      ...start(id),
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: before },
    ])
}

/** The stream ends inside the arguments of a tool call; the call carries `{}`. */
export function cutToolArguments(name: string): Step {
  const id = nextId()
  return () =>
    streamOf([
      ...start(id),
      { type: 'tool-input-start', id: 'cut', toolName: name },
      { type: 'tool-input-delta', id: 'cut', delta: '{"quer' },
      { type: 'tool-call', toolCallId: 'cut', toolName: name, input: '{}' },
      finish('tool-calls', 'tool_calls'),
    ])
}

/** A text answer that arrives slowly and stops when its reader cancels. */
export function slowText({
  chunks = 50,
  everyMs = 20,
}: { chunks?: number; everyMs?: number } = {}): Step & { cancelled: boolean } {
  const id = nextId()
  const state = { cancelled: false }
  const step: Step = () => {
    const timers = new Set<ReturnType<typeof setTimeout>>()
    let sent = 0
    const stream = new ReadableStream<StreamPart>({
      start(controller) {
        for (const part of [
          ...start(id),
          { type: 'text-start', id: 't1' } as const,
        ]) {
          controller.enqueue(part)
        }
      },
      pull(controller) {
        return new Promise<void>(resolve => {
          const timer = setTimeout(() => {
            timers.delete(timer)
            sent += 1
            if (sent > chunks) {
              controller.enqueue({ type: 'text-end', id: 't1' })
              controller.enqueue(finish('stop', 'stop'))
              controller.close()
            } else {
              controller.enqueue({
                type: 'text-delta',
                id: 't1',
                delta: `word${String(sent)} `,
              })
            }
            resolve()
          }, everyMs)
          timers.add(timer)
        })
      },
      cancel() {
        state.cancelled = true
        for (const timer of timers) clearTimeout(timer)
      },
    })
    return { stream }
  }
  return Object.defineProperty(step, 'cancelled', {
    get: () => state.cancelled,
  }) as Step & { cancelled: boolean }
}

/** A model call that never sends anything and ends when its reader cancels. */
export function silent(): Step {
  return () => ({
    stream: new ReadableStream<StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'stream-start', warnings: [] })
      },
    }),
  })
}

/**
 * A model that plays `steps` in order, one per call attempt. A call past the
 * last step fails the test. The mock keeps every request in `doStreamCalls`.
 */
export function scriptedModel(steps: Step[]): Mock {
  let attempt = 0
  return new MockLanguageModelV4({
    doStream: async options => {
      const step = steps[attempt]
      attempt += 1
      if (step === undefined) {
        throw new Error(`the script has no step ${String(attempt)}`)
      }
      return step(options, attempt)
    },
  })
}

const noSources: Sources<'openrouter'> = {
  fetch: () => Promise.reject(new Error('no sources in this test')),
  fetchRaw: () => Promise.reject(new Error('no sources in this test')),
  parse: () => {
    throw new Error('no sources in this test')
  },
}

const quiet = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const noRecorder = {
  open: () => Promise.resolve('row'),
  update: () => Promise.resolve(),
}

const testConfig = loadConfig({ HTTP_CONTACT: 'dev@example.com' })

/** A model client over `model`; a call is recorded where the caller binds it. */
export function testClient(model: Mock): ModelClient {
  return createModelClient({
    config: testConfig,
    logger: quiet,
    sources: noSources,
    languageModel: () => model,
  })
}

/** The bound `stream` of a model client over `model`, with no ledger. */
export function testStream(model: Mock): Bound['stream'] {
  const bound = createModelClient({
    config: testConfig,
    logger: quiet,
    sources: noSources,
    languageModel: () => model,
  }).bind({ record: noRecorder, scope: {} })
  return call => bound.stream(call)
}

/** The bound `stream` over a `fetch` that serves recorded responses, with a dummy key. */
export function replayStream(entries: readonly SnapshotFileEntry[]): {
  stream: Bound['stream']
  calls: () => number
} {
  const transport = sequenceFetch(entries)
  const bound = createModelClient({
    config: { ...testConfig, OPENROUTER_API_KEY: 'sk-or-test-dummy' },
    logger: quiet,
    sources: noSources,
    transport: transport.fetch,
  }).bind({ record: noRecorder, scope: {} })
  return { stream: call => bound.stream(call), calls: transport.calls }
}

/**
 * A `fetch` that answers its n-th call with the n-th recorded response,
 * whatever the request says; a call past the last response throws.
 */
export function sequenceFetch(entries: readonly SnapshotFileEntry[]): {
  fetch: typeof fetch
  calls: () => number
} {
  let calls = 0
  const answer: typeof fetch = () => {
    const response = entries[calls]?.snapshot.responses[0]
    calls += 1
    if (response === undefined) {
      return Promise.reject(
        new Error(`no recorded response for call ${String(calls)}`),
      )
    }
    const headers = new Headers()
    for (const [name, value] of Object.entries(response.headers)) {
      headers.set(name, Array.isArray(value) ? value.join(', ') : value)
    }
    return Promise.resolve(
      new Response(Buffer.from(response.body, 'base64'), {
        status: response.statusCode,
        headers,
      }),
    )
  }
  return { fetch: answer, calls: () => calls }
}

/** Gives the mock a non-streamed answer too, for the title call. */
export function withText(model: Mock, value: string): Mock {
  model.doGenerate = () =>
    Promise.resolve({
      content: [{ type: 'text', text: value }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage,
      warnings: [],
      response: { id: 'gen-text' },
    })
  return model
}

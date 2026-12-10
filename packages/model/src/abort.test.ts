import { afterEach, describe, expect, test, vi } from 'vitest'
import { createModelClient, QUIETED_FIELDS } from './client.ts'
import { ModelCallError } from './errors.ts'
import {
  MockLanguageModelV4,
  streamOf,
  textParts,
  type StreamPart,
  type StreamResult,
} from './fake-model.ts'
import {
  baseConfig,
  memoryRecorder,
  noSources,
  testLogger,
} from './test-support.ts'

const head: StreamPart[] = [
  { type: 'stream-start', warnings: [] },
  { type: 'response-metadata', id: 'gen-abort', modelId: 'x/chat' },
  { type: 'text-start', id: 't1' },
  { type: 'text-delta', id: 't1', delta: 'Hel' },
]

/** A stream that sends `parts`, then neither ends nor fails until it is cancelled. */
function hanging(parts: StreamPart[]): StreamResult {
  return {
    stream: new ReadableStream<StreamPart>({
      start(controller) {
        for (const part of parts) controller.enqueue(part)
      },
    }),
  }
}

/** A stream that sends `parts`, then fails. */
function failing(parts: StreamPart[], error: Error): StreamResult {
  let sent = 0
  return {
    stream: new ReadableStream<StreamPart>({
      pull(controller) {
        const next = parts[sent]
        sent += 1
        if (next === undefined) controller.error(error)
        else controller.enqueue(next)
      },
    }),
  }
}

function setup(model: MockLanguageModelV4) {
  const { logger } = testLogger()
  const client = createModelClient({
    config: baseConfig,
    logger,
    sources: noSources,
    languageModel: () => model,
  })
  return { client, ...memoryRecorder() }
}

describe('a stopped or failed call', () => {
  test('an abort after the first text leaves one aborted row with its generation id and no cost', async () => {
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () => Promise.resolve(hanging(head)),
      }),
    )
    const controller = new AbortController()
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      prompt: 'hi',
      abortSignal: controller.signal,
    })
    for await (const part of result.stream) {
      if (part.type === 'text-delta') {
        controller.abort()
        break
      }
    }
    await vi.waitFor(() => {
      expect(rows[0]?.ended).toBe('aborted')
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      ended: 'aborted',
      generationId: 'gen-abort',
    })
    expect(rows[0]).not.toHaveProperty('cost')
    expect(rows[0]).not.toHaveProperty('inputTokens')
  })

  test('an abort before the generation id arrives leaves an aborted row with no id', async () => {
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () =>
          Promise.resolve(hanging([{ type: 'stream-start', warnings: [] }])),
      }),
    )
    const controller = new AbortController()
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      prompt: 'hi',
      abortSignal: controller.signal,
    })
    for await (const part of result.stream) {
      if (part.type === 'start') controller.abort()
    }
    await vi.waitFor(() => {
      expect(rows[0]?.ended).toBe('aborted')
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).not.toHaveProperty('generationId')
  })

  test('a stream that errors before any token leaves an error row with no id', async () => {
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () =>
          Promise.resolve(failing([], new Error('connection reset'))),
      }),
    )
    const onError = vi.fn()
    await Promise.resolve(
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        onError,
      }).text,
    ).catch(() => undefined)
    await vi.waitFor(() => {
      expect(rows.map(row => row.ended)).toContain('error')
    })
    expect(rows.every(row => row.generationId === undefined)).toBe(true)
  })

  test('a mid-stream error leaves an error row', async () => {
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () =>
          Promise.resolve(failing(head, new Error('connection reset'))),
      }),
    )
    await Promise.resolve(
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        maxOutputTokens: 100,
        onError: () => undefined,
      }).text,
    ).catch(() => undefined)
    await vi.waitFor(() => {
      expect(rows.at(-1)?.ended).toBe('error')
    })
    expect(rows.at(-1)).toMatchObject({
      ended: 'error',
      generationId: 'gen-abort',
    })
  })

  test('a timeout mid-stream is an abort: an aborted row, and nothing is wrapped', async () => {
    const timeout = new DOMException('timed out', 'TimeoutError')
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () => Promise.resolve(failing(head, timeout)),
      }),
    )
    const onError = vi.fn()
    await Promise.resolve(
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        onError,
      }).text,
    ).catch(() => undefined)
    await vi.waitFor(() => {
      expect(rows.at(-1)?.ended).toBe('aborted')
    })
    for (const [call] of onError.mock.calls as [{ error: unknown }][]) {
      expect(call.error).not.toBeInstanceOf(ModelCallError)
    }
  })

  test('a timeout of generate leaves an aborted row and reaches the caller as it is', async () => {
    const timeout = new DOMException('timed out', 'TimeoutError')
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({ doGenerate: () => Promise.reject(timeout) }),
    )
    const error = await client
      .generate({ purpose: 'chat', record: recorder, prompt: 'hi' })
      .catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(ModelCallError)
    await vi.waitFor(() => {
      expect(rows.at(-1)?.ended).toBe('aborted')
    })
  })
})

describe('an abort does not crash the process', () => {
  const rejections: unknown[] = []
  const nextTurn = () => new Promise(resolve => setImmediate(resolve))
  const listener = (reason: unknown) => rejections.push(reason)

  afterEach(() => {
    process.off('unhandledRejection', listener)
    rejections.length = 0
  })

  test('20 aborts raise no unhandled rejection, and the consumer sees the abort', async () => {
    process.on('unhandledRejection', listener)
    const { client, rows, recorder } = setup(
      new MockLanguageModelV4({
        doStream: () => Promise.resolve(hanging(head)),
      }),
    )
    for (let run = 0; run < 20; run += 1) {
      const controller = new AbortController()
      const result = client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        abortSignal: controller.signal,
      })
      let sawAbort = false
      for await (const part of result.stream) {
        if (part.type === 'text-delta') controller.abort()
        if (part.type === 'abort') sawAbort = true
      }
      expect(sawAbort).toBe(true)
    }
    await vi.waitFor(() => {
      expect(rows.filter(row => row.ended === 'aborted')).toHaveLength(20)
    })
    await nextTurn()
    expect(rejections).toEqual([])
  })

  test('every promise field of the stream result is quieted', () => {
    const { client, recorder } = setup(
      new MockLanguageModelV4({
        doStream: [streamOf(textParts('gen-1'))],
      }),
    )
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      prompt: 'hi',
    })
    const promiseFields = new Set<string>()
    for (
      let proto: object | null = result;
      proto !== null && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto) as object | null
    ) {
      for (const [name, descriptor] of Object.entries(
        Object.getOwnPropertyDescriptors(proto),
      )) {
        if (name === 'constructor') continue
        try {
          const value: unknown = descriptor.get
            ? descriptor.get.call(result)
            : descriptor.value
          if (
            typeof value === 'object' &&
            value !== null &&
            'then' in value &&
            typeof value.then === 'function'
          ) {
            promiseFields.add(name)
          }
        } catch {
          // A getter that throws has no promise.
        }
      }
    }
    expect(promiseFields.size).toBeGreaterThan(10)
    expect(
      [...promiseFields].filter(name => !QUIETED_FIELDS.includes(name)),
    ).toEqual([])
  })
})

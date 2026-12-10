import { APICallError, RetryError } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { createModelClient } from './client.ts'
import {
  ModelCallError,
  ModelUnavailableError,
  toModelCallError,
} from './errors.ts'
import { MockLanguageModelV4 } from './fake-model.ts'
import {
  baseConfig,
  memoryRecorder,
  noSources,
  testLogger,
} from './test-support.ts'

describe('without a key', () => {
  const { logger } = testLogger()
  const { rows, recorder } = memoryRecorder()
  const client = createModelClient({
    config: { ...baseConfig, OPENROUTER_API_KEY: undefined },
    logger,
    sources: noSources,
  })

  test('creating the client does not throw', () => {
    expect(client).toBeDefined()
  })

  test('every call is refused clearly and writes no row', async () => {
    expect(() =>
      client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' }),
    ).toThrow(ModelUnavailableError)
    await expect(
      client.generate({ purpose: 'chat', record: recorder, prompt: 'hi' }),
    ).rejects.toThrow(/OPENROUTER_API_KEY/)
    expect(rows).toEqual([])
  })
})

describe('a failing call', () => {
  const MARKER = 'PROMPT-MARKER-5c1e'
  const failure = (retryable = false) =>
    new APICallError({
      message: 'Provider returned error',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      requestBodyValues: { messages: [{ content: MARKER }] },
      statusCode: retryable ? 503 : 400,
      isRetryable: retryable,
      responseHeaders: { authorization: `Bearer ${MARKER}` },
    })

  test('generate throws a ModelCallError with status and retryable, and no request', async () => {
    const { logger } = testLogger()
    const client = createModelClient({
      config: baseConfig,
      logger,
      sources: noSources,
      languageModel: () =>
        new MockLanguageModelV4({
          doGenerate: () => Promise.reject(failure()),
        }),
    })
    const { recorder } = memoryRecorder()
    const error = await client
      .generate({
        purpose: 'chat',
        record: recorder,
        prompt: MARKER,
        maxOutputTokens: 10,
      })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ModelCallError)
    const call = error as ModelCallError
    expect(call.status).toBe(400)
    expect(call.retryable).toBe(false)
    expect(call.message).not.toContain(MARKER)
    expect(JSON.stringify(call)).not.toContain(MARKER)
    expect(call.cause).toBeUndefined()
  })

  test('a stream failure reaches onError as a ModelCallError and is logged without the request', async () => {
    const { logger, out } = testLogger()
    const client = createModelClient({
      config: baseConfig,
      logger,
      sources: noSources,
      languageModel: () =>
        new MockLanguageModelV4({
          doStream: () => Promise.reject(failure()),
        }),
    })
    const { recorder } = memoryRecorder()
    const seen = vi.fn()
    await Promise.resolve(
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: MARKER,
        onError: ({ error }: { error: unknown }) => {
          seen(error)
        },
      }).text,
    ).catch(() => undefined)
    expect(seen).toHaveBeenCalled()
    expect(seen.mock.calls[0]?.[0]).toBeInstanceOf(ModelCallError)
    expect(out.text()).not.toContain(MARKER)
  })

  test('a retryable failure keeps its status after the SDK gives up', () => {
    const gaveUp = new RetryError({
      message: 'Failed after 3 attempts',
      reason: 'maxRetriesExceeded',
      errors: [failure(true)],
    })
    const mapped = toModelCallError(gaveUp) as ModelCallError
    expect(mapped).toBeInstanceOf(ModelCallError)
    expect([mapped.status, mapped.retryable]).toEqual([503, true])
    expect(mapped.message).not.toContain(MARKER)
  })

  test('an error that is not an API error keeps its name, and nothing else', () => {
    const mapped = toModelCallError(
      new TypeError(`bad ${MARKER}`),
    ) as ModelCallError
    expect(mapped).toBeInstanceOf(ModelCallError)
    expect(mapped.errorName).toBe('TypeError')
    expect(mapped.message).toBe('The model call failed')
    expect(mapped.cause).toBeUndefined()
    expect(JSON.stringify(mapped)).not.toContain(MARKER)
    expect((toModelCallError('plain text') as ModelCallError).errorName).toBe(
      'unknown',
    )
  })

  test('a timeout is not turned into a ModelCallError', () => {
    const timeout = new DOMException('timed out', 'TimeoutError')
    expect(toModelCallError(timeout)).toBe(timeout)
  })

  test('an abort is not turned into a ModelCallError', async () => {
    const { logger } = testLogger()
    const abort = new DOMException('aborted', 'AbortError')
    const client = createModelClient({
      config: baseConfig,
      logger,
      sources: noSources,
      languageModel: () =>
        new MockLanguageModelV4({ doGenerate: () => Promise.reject(abort) }),
    })
    const { recorder } = memoryRecorder()
    const error = await client
      .generate({ purpose: 'chat', record: recorder, prompt: 'hi' })
      .catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(ModelCallError)
  })
})

describe('bind', () => {
  test('a bound client records through its recorder with its scope, and a call scope adds to it', async () => {
    const { logger } = testLogger()
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'ok' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    })
    const client = createModelClient({
      config: baseConfig,
      logger,
      sources: noSources,
      languageModel: () => model,
    })
    const { rows, recorder } = memoryRecorder()
    const bound = client.bind({ record: recorder, scope: { userId: 'u-1' } })
    await bound.generate({
      purpose: 'summary',
      scope: { conversationId: 'c-9' },
      prompt: 'hi',
    })
    expect(rows[0]).toMatchObject({
      purpose: 'summary',
      userId: 'u-1',
      conversationId: 'c-9',
    })
  })
})

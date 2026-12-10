import { APICallError, isStepCount, tool } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { createModelClient } from './client.ts'
import {
  MockLanguageModelV4,
  streamOf,
  textParts,
  toolParts,
  usage,
  openrouterMetadata,
} from './fake-model.ts'
import {
  baseConfig,
  memoryRecorder,
  noSources,
  testLogger,
} from './test-support.ts'

function clientFor(model: MockLanguageModelV4) {
  const { logger, out } = testLogger()
  const client = createModelClient({
    config: baseConfig,
    logger,
    sources: noSources,
    languageModel: () => model,
  })
  return { client, out }
}

const scope = { userId: 'u-1', conversationId: 'c-1', messageId: 'm-1' }

describe('the ledger row of a call', () => {
  test('a streamed call writes one row with usage, cost and provider', async () => {
    const { client } = clientFor(
      new MockLanguageModelV4({ doStream: [streamOf(textParts('gen-1'))] }),
    )
    const { rows, recorder } = memoryRecorder()
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      scope,
      prompt: 'hi',
    })
    await result.text
    expect(rows).toEqual([
      {
        id: 'row-1',
        purpose: 'chat',
        model: 'x/chat',
        userId: 'u-1',
        conversationId: 'c-1',
        messageId: 'm-1',
        generationId: 'gen-1',
        provider: 'Anthropic',
        inputTokens: 10,
        outputTokens: 5,
        cachedTokens: 4,
        cost: 0.0001,
        ended: 'stop',
      },
    ])
  })

  test('a generate call writes the same row', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'Hello' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
        response: { id: 'gen-g' },
        providerMetadata: openrouterMetadata(0.0002),
      },
    })
    const { client } = clientFor(model)
    const { rows, recorder } = memoryRecorder()
    const result = await client.generate({
      purpose: 'summary',
      record: recorder,
      scope: { userId: 'u-1' },
      prompt: 'hi',
    })
    expect(result.text).toBe('Hello')
    expect(rows).toEqual([
      {
        id: 'row-1',
        purpose: 'summary',
        model: 'x/summary',
        userId: 'u-1',
        generationId: 'gen-g',
        provider: 'Anthropic',
        inputTokens: 10,
        outputTokens: 5,
        cachedTokens: 4,
        cost: 0.0002,
        ended: 'stop',
      },
    ])
  })

  test('a finish reason of length is recorded as length', async () => {
    const { client } = clientFor(
      new MockLanguageModelV4({
        doStream: [streamOf(textParts('gen-1', 'cut', { reason: 'length' }))],
      }),
    )
    const { rows, recorder } = memoryRecorder()
    await client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' })
      .text
    expect(rows[0]?.ended).toBe('length')
  })

  test('usage without a cost leaves the cost for the fill job', async () => {
    const { client } = clientFor(
      new MockLanguageModelV4({
        doStream: [streamOf(textParts('gen-1', 'x', { cost: null }))],
      }),
    )
    const { rows, recorder } = memoryRecorder()
    await client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' })
      .text
    expect(rows[0]).toMatchObject({ ended: 'stop', inputTokens: 10 })
    expect(rows[0]).not.toHaveProperty('cost')
  })

  test('a turn of three steps writes three rows, each with its own generation id', async () => {
    const { client } = clientFor(
      new MockLanguageModelV4({
        doStream: [
          streamOf(toolParts('gen-1', 'c1')),
          streamOf(toolParts('gen-2', 'c2')),
          streamOf(textParts('gen-3', 'done')),
        ],
      }),
    )
    const { rows, recorder } = memoryRecorder()
    const lookup = tool({
      inputSchema: z.object({ q: z.string() }),
      execute: () => ({ ok: true }),
    })
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      scope,
      prompt: 'hi',
      tools: { lookup },
      stopWhen: isStepCount(5),
    })
    await result.text
    expect(rows.map(row => [row.generationId, row.ended])).toEqual([
      ['gen-1', 'tool-calls'],
      ['gen-2', 'tool-calls'],
      ['gen-3', 'stop'],
    ])
  })

  test('a 429 then success writes two rows: the first error with no id, the second stop', async () => {
    const tooMany = new APICallError({
      message: 'rate limited',
      url: 'https://x.test',
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: true,
    })
    let attempts = 0
    const model = new MockLanguageModelV4({
      doStream: () => {
        attempts += 1
        return attempts === 1
          ? Promise.reject(tooMany)
          : Promise.resolve(streamOf(textParts('gen-ok')))
      },
    })
    const { client } = clientFor(model)
    const { rows, recorder } = memoryRecorder()
    await client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' })
      .text
    expect(rows.map(row => [row.generationId, row.ended])).toEqual([
      [undefined, 'error'],
      ['gen-ok', 'stop'],
    ])
  })

  test('an attempt the guard refuses writes no row', async () => {
    const model = new MockLanguageModelV4({
      doStream: [streamOf(textParts('gen-1'))],
    })
    const { client } = clientFor(model)
    const { rows, recorder } = memoryRecorder()
    const refused = new Error('limit reached')
    const result = client.stream({
      purpose: 'chat',
      record: recorder,
      prompt: 'hi',
      guardModel: {
        specificationVersion: 'v4',
        wrapStream: () => Promise.reject(refused),
      },
      onError: () => undefined,
    })
    await Promise.resolve(result.text).catch(() => undefined)
    expect(rows).toEqual([])
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('a recorder whose open rejects does not fail the call, and the error is logged without the key', async () => {
    const model = new MockLanguageModelV4({
      doStream: [streamOf(textParts('gen-1', 'fine'))],
    })
    const { client, out } = clientFor(model)
    const recorder = {
      open: vi.fn(() => Promise.reject(new Error('database is down'))),
      update: vi.fn(() => Promise.resolve()),
    }
    const text = await client.stream({
      purpose: 'chat',
      record: recorder,
      prompt: 'hi',
    }).text
    expect(text).toBe('fine')
    expect(recorder.update).not.toHaveBeenCalled()
    expect(out.lines().some(line => line.level === 50)).toBe(true)
    expect(out.text()).not.toContain('sk-or-test-key')
  })
})

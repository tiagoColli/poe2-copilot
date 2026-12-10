import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { wrapLanguageModel } from 'ai'
import { describe, expect, test } from 'vitest'
import { CallLimitReached, ModelCallRefused } from './errors.ts'
import {
  guardModel,
  type ModelCallHooks,
  type ModelCallRecord,
} from './model-guard.ts'
import {
  cutToolArguments,
  errorBeforeStart,
  scriptedModel,
  slowText,
  textStep,
  toolStep,
  type Step,
} from './test-model.ts'

function setup(steps: Step[], limit = 10, hooks: ModelCallHooks = {}) {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const model = scriptedModel(steps)
  const guard = guardModel({ limit, hooks, logger })
  const wrapped = wrapLanguageModel({
    model,
    middleware: guard.middleware,
  })
  return { model, guard, wrapped, out }
}

async function read(wrapped: ReturnType<typeof setup>['wrapped']) {
  const { stream } = await wrapped.doStream({ prompt: [] })
  const parts: { type: string }[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('guardModel: attempts, hooks and records', () => {
  test('counts every attempt, retries included, and refuses past the limit', async () => {
    const { guard, wrapped, model } = setup(
      [textStep('a'), textStep('b'), textStep('c')],
      2,
    )
    await read(wrapped)
    await read(wrapped)
    expect(guard.attempts()).toBe(2)
    await expect(read(wrapped)).rejects.toBeInstanceOf(CallLimitReached)
    expect(model.doStreamCalls).toHaveLength(2)
    expect(guard.attempts()).toBe(2)
  })

  test('attempts() returns the number of attempts made so far', async () => {
    const { guard, wrapped } = setup([textStep('a'), textStep('b')])
    expect(guard.attempts()).toBe(0)
    await read(wrapped)
    expect(guard.attempts()).toBe(1)
    await read(wrapped)
    expect(guard.attempts()).toBe(2)
  })

  test('runs beforeModelCall before every attempt and lets it refuse', async () => {
    const seen: number[] = []
    const { wrapped, model } = setup([textStep('a'), textStep('b')], 10, {
      beforeModelCall: ({ attempt }) => {
        seen.push(attempt)
        if (attempt === 2)
          throw new ModelCallRefused('Over the cap', 'spend_cap')
      },
    })
    await read(wrapped)
    await expect(read(wrapped)).rejects.toMatchObject({
      message: 'Over the cap',
      code: 'spend_cap',
    })
    expect(seen).toEqual([1, 2])
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('gives afterModelCall one record per attempt with generation id, usage, provider metadata and how it ended', async () => {
    const records: ModelCallRecord[] = []
    const { guard, wrapped } = setup(
      [
        errorBeforeStart(500, true),
        textStep('hi', 'gen-a'),
        cutToolArguments('lookup'),
      ],
      10,
      { afterModelCall: record => void records.push(record) },
    )
    await expect(read(wrapped)).rejects.toThrow()
    await read(wrapped)
    await read(wrapped)
    await guard.settled()
    expect(records.map(record => record.attempt)).toEqual([1, 2, 3])
    expect(records[0]).toMatchObject({
      ended: 'error',
      generationId: undefined,
    })
    expect(records[1]).toMatchObject({
      ended: 'finished',
      generationId: 'gen-a',
      finishReason: 'stop',
      inputTokens: 10,
      outputTokens: 5,
      cachedTokens: 4,
      costUsd: 0.0001,
    })
    expect(records[1]?.providerMetadata).toMatchObject({
      openrouter: { provider: 'Anthropic' },
    })
  })

  test('records a stream that was cancelled and one that ended without a finish', async () => {
    const records: ModelCallRecord[] = []
    const slow = slowText({ chunks: 100, everyMs: 5 })
    const { guard, wrapped } = setup([slow], 10, {
      afterModelCall: record => void records.push(record),
    })
    const { stream } = await wrapped.doStream({ prompt: [] })
    const reader = stream.getReader()
    await reader.read()
    await reader.read()
    await reader.cancel()
    await guard.settled()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ ended: 'cancelled' })
    expect(records[0]?.generationId).toMatch(/^gen-/)
  })

  test('a call that times out before it starts is recorded as cancelled, not as an error', async () => {
    const records: ModelCallRecord[] = []
    const { guard, wrapped } = setup(
      [
        () => {
          throw new DOMException('timed out', 'TimeoutError')
        },
      ],
      10,
      { afterModelCall: record => void records.push(record) },
    )
    await expect(read(wrapped)).rejects.toThrow('timed out')
    await guard.settled()
    expect(records[0]).toMatchObject({ ended: 'cancelled' })
  })

  test('a failing afterModelCall does not break the call', async () => {
    const { guard, wrapped, out } = setup([textStep('a')], 10, {
      afterModelCall: () => {
        throw new Error('ledger down')
      },
    })
    const parts = await read(wrapped)
    await guard.settled()
    expect(parts.some(part => part.type === 'text-delta')).toBe(true)
    expect(JSON.stringify(out.lines())).toContain('afterModelCall failed')
  })
})

describe('guardModel: cut tool arguments', () => {
  test('a tool call whose streamed arguments are cut is turned into an error and not run', async () => {
    const { guard, wrapped } = setup([cutToolArguments('lookup')])
    const parts = await read(wrapped)
    expect(parts.map(part => part.type)).toContain('error')
    expect(parts.map(part => part.type)).not.toContain('tool-call')
    expect(guard.cutToolArguments()).toBe(true)
  })

  test('a complete streamed call passes through unchanged', async () => {
    const { guard, wrapped } = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
    ])
    const parts = await read(wrapped)
    expect(parts.map(part => part.type)).toContain('tool-call')
    expect(parts.map(part => part.type)).not.toContain('error')
    expect(guard.cutToolArguments()).toBe(false)
  })

  test('a call with no streamed deltas (arguments given at once) passes', async () => {
    const { wrapped } = setup([
      () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: 'tool-call',
              toolCallId: 'c1',
              toolName: 'lookup',
              input: '{}',
            })
            controller.close()
          },
        }),
      }),
    ])
    const parts = await read(wrapped)
    expect(parts.map(part => part.type)).toEqual(['tool-call'])
  })
})

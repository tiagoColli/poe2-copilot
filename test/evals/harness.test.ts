import { createRegistry, defineTool, withOrigins } from '@poe2/tools'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { unknownCostCalls } from './transcript.ts'
import { pastedItemMessage } from './cases/eval-corpus.ts'
import { createChatRunner, createEvalModel } from './loop.ts'

type Chunks = Parameters<typeof simulateReadableStream>[0]['chunks']

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
}

function finish(reason: 'stop' | 'tool-calls') {
  return {
    type: 'finish' as const,
    usage,
    finishReason: { unified: reason, raw: reason },
    providerMetadata: { openrouter: { usage: { cost: 0.002 } } },
  }
}

const textStep = (text: string) => () => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start', warnings: [] },
      { type: 'response-metadata', id: 'g1', modelId: 'x/y' },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: text },
      { type: 'text-end', id: 't' },
      finish('stop'),
    ] as Chunks,
  }),
})

const toolStep = (name: string, input: unknown) => () => {
  const json = JSON.stringify(input)
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'response-metadata', id: 'g0', modelId: 'x/y' },
        { type: 'tool-input-start', id: 'c1', toolName: name },
        { type: 'tool-input-delta', id: 'c1', delta: json },
        { type: 'tool-input-end', id: 'c1' },
        { type: 'tool-call', toolCallId: 'c1', toolName: name, input: json },
        finish('tool-calls'),
      ] as Chunks,
    }),
  }
}

function scripted(steps: (() => unknown)[]) {
  let attempt = 0
  return new MockLanguageModelV4({
    doStream: () => {
      const step = steps[attempt]
      attempt += 1
      if (step === undefined) throw new Error('the script has no more steps')
      return Promise.resolve(step() as never)
    },
  })
}

const sourced = defineTool({
  name: 'day_of_league',
  description: 'The day of the league.',
  input: z.object({}),
  output: z.object(withOrigins({ day: z.number() })),
  offeredIn: ['chat'],
  handler: () => ({
    day: 12,
    origins: [{ source: 'poe-ninja', fetchedAt: '2026-12-09T10:00:00.000Z' }],
  }),
})

const user = {
  id: '0190a1b2-0000-7000-8000-0000000000e1',
  role: 'member' as const,
}

const runtime = {
  sources: {
    fetch: () => Promise.reject(new Error('no sources')),
    fetchRaw: () => Promise.reject(new Error('no sources')),
    parse: () => {
      throw new Error('no sources')
    },
  },
  db: undefined,
  jobs: undefined,
}

async function runner(model: MockLanguageModelV4) {
  return createChatRunner(createEvalModel({}, () => model))
}

describe('the harness', () => {
  test('runs a scripted turn through the loop with the stub tool', async () => {
    const run = await runner(
      scripted([toolStep('day_of_league', {}), textStep('It is day 12.')]),
    )
    const transcript = await run({
      message: 'what day is it?',
      registry: createRegistry([sourced]),
      runtime,
      user,
    })
    expect(transcript.error).toBeUndefined()
    expect(transcript.answer).toBe('It is day 12.')
    expect(transcript.toolCalls).toEqual([
      {
        name: 'day_of_league',
        input: {},
        ok: true,
        result: expect.objectContaining({ day: 12 }) as unknown,
      },
    ])
    expect(transcript.calls).toHaveLength(2)
    expect(transcript.calls[0]?.cost).toBeCloseTo(0.002)
  })

  test('a call without a reported cost has no cost, not zero', async () => {
    const free = () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'response-metadata', id: 'g1', modelId: 'x/y' },
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'hi' },
          { type: 'text-end', id: 't' },
          {
            type: 'finish' as const,
            usage,
            finishReason: { unified: 'stop' as const, raw: 'stop' },
          },
        ] as Chunks,
      }),
    })
    const run = await runner(scripted([free]))
    const transcript = await run({
      message: 'hello',
      registry: createRegistry([sourced]),
      runtime,
      user,
    })
    expect(transcript.calls).toHaveLength(1)
    expect(transcript.calls[0]?.cost).toBeUndefined()
    expect(unknownCostCalls(transcript.calls)).toBe(1)
  })

  test('a pasted item reaches the model as the stored summary, not the raw text', async () => {
    const model = scripted([textStep('ok')])
    const run = await runner(model)
    await run({
      message: pastedItemMessage('what is it worth?'),
      registry: createRegistry([sourced]),
      runtime,
      user,
    })
    const sent = JSON.stringify(model.doStreamCalls[0]?.prompt)
    expect(sent).toContain('Pasted item, id ')
    expect(sent).toContain('Modifiers as pasted')
    expect(sent).not.toContain('Item Class: Rings')
  })

  test('a session block reaches the request as a leading user message', async () => {
    const model = scripted([textStep('ok')])
    const run = await runner(model)
    await run({
      message: 'hello',
      session: 'Background: the user plays melee.',
      registry: createRegistry([sourced]),
      runtime,
      user,
    })
    const prompt = model.doStreamCalls[0]?.prompt ?? []
    const users = prompt.filter(message => message.role === 'user')
    expect(JSON.stringify(users[0])).toContain('plays melee')
    expect(JSON.stringify(users.at(-1))).toContain('hello')
  })

  test('a model that throws becomes an error, not an exception', async () => {
    const run = await runner(
      new MockLanguageModelV4({
        doStream: () => Promise.reject(new Error('model down')),
      }),
    )
    const transcript = await run({
      message: 'hi',
      registry: createRegistry([sourced]),
      runtime,
      user,
    })
    expect(transcript.error).toBeDefined()
  })

  test('load_skill is recorded in loadedSkills', async () => {
    const { registry } = await import('@poe2/tools')
    const run = await runner(
      scripted([toolStep('load_skill', { name: 'economy' }), textStep('done')]),
    )
    const transcript = await run({
      message: 'prices?',
      registry,
      runtime,
      user,
    })
    expect(transcript.toolCalls[0]?.name).toBe('load_skill')
    expect(transcript.loadedSkills).toEqual(['economy'])
  })
})

import { describe, expect, expectTypeOf, test } from 'vitest'
import { z } from 'zod'
import { tool } from 'ai'
import { createModelClient } from './client.ts'
import {
  memoryRecorder,
  baseConfig,
  KEY,
  noSources,
  stubTransport,
  testLogger,
} from './test-support.ts'
import type { ModelConfig } from './settings.ts'

function setup(config: Partial<ModelConfig> = {}) {
  const { sent, transport } = stubTransport()
  const { logger, out } = testLogger()
  const client = createModelClient({
    config: { ...baseConfig, ...config },
    logger,
    sources: noSources,
    transport,
  })
  return { client, sent, out, ...memoryRecorder() }
}

async function drain(result: { text: PromiseLike<string> }) {
  return result.text
}

describe('the request a call sends', () => {
  test('sends the model, effort, output limit, session and user, and no fallback model', async () => {
    const { client, sent, recorder } = setup()
    await drain(
      client.stream({
        purpose: 'chat',
        record: recorder,
        scope: { userId: 'u-1', conversationId: 'c-1' },
        prompt: 'hi',
      }),
    )
    const body = sent[0]?.body
    expect(body).toMatchObject({
      model: 'x/chat',
      max_tokens: 4000,
      reasoning: { effort: 'low' },
      session_id: 'c-1',
      user: 'u-1',
      stream: true,
    })
    expect(body).not.toHaveProperty('models')
    expect(body).not.toHaveProperty('provider')
  })

  test('picks the model by purpose, and a call-level model replaces it', async () => {
    const { client, sent, recorder } = setup()
    for (const purpose of ['title', 'summary', 'memory'] as const) {
      await drain(client.stream({ purpose, record: recorder, prompt: 'hi' }))
    }
    await drain(
      client.stream({
        purpose: 'chat',
        record: recorder,
        model: 'x/y',
        prompt: 'hi',
      }),
    )
    expect(sent.map(request => request.body.model)).toEqual([
      'x/title',
      'x/summary',
      'x/memory',
      'x/y',
    ])
  })

  test('the effort comes from config', async () => {
    const { client, sent, recorder } = setup({ MODEL_REASONING_EFFORT: 'none' })
    await drain(
      client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' }),
    )
    expect(sent[0]?.body.reasoning).toEqual({ effort: 'none' })
  })

  test('a call may lower the output limit but not raise it above the setting', async () => {
    const { client, sent, recorder } = setup()
    await drain(
      client.stream({
        purpose: 'title',
        record: recorder,
        prompt: 'hi',
        maxOutputTokens: 200,
      }),
    )
    await drain(
      client.stream({
        purpose: 'title',
        record: recorder,
        prompt: 'hi',
        maxOutputTokens: 8000,
      }),
    )
    expect(sent.map(request => request.body.max_tokens)).toEqual([200, 4000])
  })

  test('a call with no conversation and no user sends neither session_id nor user', async () => {
    const { client, sent, recorder } = setup()
    await drain(
      client.stream({ purpose: 'summary', record: recorder, prompt: 'hi' }),
    )
    expect(sent[0]?.body).not.toHaveProperty('session_id')
    expect(sent[0]?.body).not.toHaveProperty('user')
  })

  test('generate sends the same settings, not streamed', async () => {
    const { sent, transport } = stubTransport()
    const { logger } = testLogger()
    const client = createModelClient({
      config: baseConfig,
      logger,
      sources: noSources,
      transport,
    })
    const { recorder } = memoryRecorder()
    // the stub answers an SSE body, so only the request is checked
    await client
      .generate({
        purpose: 'chat',
        record: recorder,
        scope: { userId: 'u-1', conversationId: 'c-1' },
        prompt: 'hi',
      })
      .catch(() => undefined)
    expect(sent[0]?.body).toMatchObject({
      model: 'x/chat',
      max_tokens: 4000,
      session_id: 'c-1',
      user: 'u-1',
    })
    expect(sent[0]?.body).not.toHaveProperty('models')
  })

  test('the bearer header carries the key, and the key is never logged', async () => {
    const { client, sent, out, recorder } = setup()
    await drain(
      client.stream({ purpose: 'chat', record: recorder, prompt: 'hi' }),
    )
    expect(sent[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(out.text()).not.toContain(KEY)
  })
})

describe('the call type', () => {
  test('accepts the loop options, output, timeout and a model id', () => {
    const { client, recorder } = setup()
    const lookup = tool({
      inputSchema: z.object({ q: z.string() }),
      execute: () => ({ ok: true }),
    })
    // Never run: the check is that the call type-checks.
    const compile = () =>
      client.stream({
        purpose: 'chat',
        record: recorder,
        scope: { userId: 'u', conversationId: 'c', messageId: 'm' },
        model: 'x/y',
        messages: [{ role: 'user', content: 'hi' }],
        tools: { lookup },
        timeout: 1000,
        toolCallConcurrency: 2,
        prepareStep: () => ({}),
        onStepEnd: () => undefined,
        onEnd: () => undefined,
      })
    expectTypeOf(compile).toBeFunction()
  })

  test('rejects the SDK model object, providerOptions, retries and a call without record', () => {
    const { client, recorder } = setup()
    const compile = () => {
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        // @ts-expect-error the model is a config value naming a model
        model: { id: 'x' },
      })
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        // @ts-expect-error provider options belong to this package
        providerOptions: {},
      })
      client.stream({
        purpose: 'chat',
        record: recorder,
        prompt: 'hi',
        // @ts-expect-error retries belong to this package
        maxRetries: 9,
      })
      // @ts-expect-error a raw call must say where it is recorded
      client.stream({ purpose: 'chat', prompt: 'hi' })
      client
        .bind({ record: recorder, scope: { userId: 'u' } })
        .stream({ purpose: 'chat', prompt: 'hi' })
    }
    expectTypeOf(compile).toBeFunction()
  })
})

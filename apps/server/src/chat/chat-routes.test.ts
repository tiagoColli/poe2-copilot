import { createLogger, loadConfig } from '@poe2/core'
import { testCompaction } from './context/test-turns.ts'
import { createRegistry, defineTool } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { ToolRuntime } from '../run-tool.ts'
import type { ApiUser } from './api.ts'
import { chatRoutes } from './chat-routes.ts'
import { createConversationService } from './conversation-service.ts'
import { chatLimits } from './limits.ts'
import {
  scriptedModel,
  testClient,
  textStep,
  toolStep,
  type Step,
} from './test-model.ts'
import { createFakeStore } from './test-data.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'
import type { ChatTurnDeps } from './turn.ts'
import { createTurnRegistry } from './turn-registry.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}
const limits = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))
const A: ApiUser = { id: 'user-a', role: 'member' }
const B: ApiUser = { id: 'user-b', role: 'member' }

let slowMs = 0
const lookup = defineTool({
  name: 'lookup',
  description: 'Looks a value up.',
  input: z.object({ q: z.string() }),
  output: z.unknown(),
  handler: async ({ q }) => {
    if (slowMs > 0) await new Promise(resolve => setTimeout(resolve, slowMs))
    return { value: q }
  },
})

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
  slowMs = 0
})

async function server(steps: Step[], keepAliveMs?: number) {
  const store = createFakeStore()
  const turns = createTurnRegistry({ stopWaitMs: 3000 })
  const mock = scriptedModel(steps)
  const turn: ChatTurnDeps = {
    logger,
    registry: turns,
    model: testClient(mock),
    toolbox: { registry: createRegistry([lookup]), runtime: noRuntime },
    limits,
    instructions: 'SYSTEM',
    compaction: testCompaction(),
    serviceFor: data => createConversationService({ data, logger, turns }),
  }
  chat = await startTestChat({
    routes: chatRoutes({ turn, ...(keepAliveMs && { keepAliveMs }) }),
    context: user => store.forUser(user.id),
  })
  const url = chat.url
  const post = (
    user: ApiUser | undefined,
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ) =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(user && asUser(user)),
      },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    })
  const conversation = await store.forUser(A.id).conversations.create()
  return { store, turns, mock, post, id: conversation.id }
}

const send = (id: string, clientId = 'c1', text = 'hello') => ({
  conversationId: id,
  message: { clientId, text },
})

function answers(store: ReturnType<typeof createFakeStore>) {
  return store.allMessages().filter(m => m.role === 'assistant')
}

describe('POST /api/chat', () => {
  test('streams the answer in the AI SDK format and stores it', async () => {
    const ctx = await server([textStep('Hello there')])
    const response = await ctx.post(A, '/api/chat', send(ctx.id))
    expect(response.status).toBe(200)
    expect(response.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1')
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const body = await response.text()
    expect(body).toContain('"type":"start"')
    expect(body).toContain('"type":"finish"')
    expect(body.trim().endsWith('data: [DONE]')).toBe(true)
    await vi.waitFor(() => {
      expect(answers(ctx.store)[0]?.status).toBe('complete')
    })
  })

  test('sends the stream uncompressed and unbuffered, with no content length', async () => {
    const ctx = await server([textStep('x')])
    const response = await ctx.post(A, '/api/chat', send(ctx.id))
    expect(response.headers.get('content-encoding')).toBe('none')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('cache-control')).toContain('no-transform')
    expect(response.headers.get('content-length')).toBeNull()
    await response.text()
  })

  test('keeps the stream alive with comments while a tool is silent', async () => {
    slowMs = 400
    const ctx = await server(
      [toolStep([{ name: 'lookup', input: { q: 'a' } }]), textStep('done')],
      50,
    )
    const body = await (await ctx.post(A, '/api/chat', send(ctx.id))).text()
    expect(body).toContain(': keep-alive')
  })

  test('a disconnect in mid-turn still stores the answer', async () => {
    slowMs = 300
    const ctx = await server([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('finished anyway'),
    ])
    const abort = new AbortController()
    const response = await ctx.post(A, '/api/chat', send(ctx.id), abort.signal)
    const reader = response.body?.getReader()
    await reader?.read()
    abort.abort()
    await vi.waitFor(
      () => {
        expect(answers(ctx.store)[0]?.status).toBe('complete')
      },
      { timeout: 5000 },
    )
    expect(JSON.stringify(answers(ctx.store)[0]?.parts)).toContain(
      'finished anyway',
    )
    expect(ctx.store.toolCalls()).toHaveLength(1)
  })

  test.each([
    ['no conversation id', { message: { clientId: 'c', text: 'x' } }],
    ['an extra field', { ...send('x'), userId: 'u' }],
    ['blank text', send('x', 'c', '   ')],
    ['a missing client id', { conversationId: 'x', message: { text: 'x' } }],
  ])('rejects %s with 400', async (_name, body) => {
    const ctx = await server([textStep('x')])
    const response = await ctx.post(A, '/api/chat', body)
    expect(response.status).toBe(400)
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
  })

  test('a malformed or foreign conversation id is 404 and stores nothing', async () => {
    const ctx = await server([textStep('x')])
    expect((await ctx.post(A, '/api/chat', send('abc'))).status).toBe(404)
    expect((await ctx.post(B, '/api/chat', send(ctx.id))).status).toBe(404)
    expect(ctx.store.allMessages()).toHaveLength(0)
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
    expect(ctx.turns.isRunning(ctx.id)).toBe(false)
  })

  test('a second message while a turn runs is refused with a clear 409', async () => {
    slowMs = 300
    const ctx = await server([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('done'),
    ])
    const first = ctx.post(A, '/api/chat', send(ctx.id))
    await vi.waitFor(() => {
      expect(ctx.turns.isRunning(ctx.id)).toBe(true)
    })
    const second = await ctx.post(A, '/api/chat', send(ctx.id, 'c2'))
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'turn_running' })
    await (await first).text()
  })

  test('is 503 with Retry-After during shutdown, 401 without a session', async () => {
    const ctx = await server([textStep('x')])
    expect((await ctx.post(undefined, '/api/chat', send(ctx.id))).status).toBe(
      401,
    )
    ctx.turns.beginShutdown()
    const response = await ctx.post(A, '/api/chat', send(ctx.id))
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('5')
  })
})

describe('POST /api/chat/:id/stop', () => {
  test('stops a running turn and answers after the save', async () => {
    slowMs = 400
    const ctx = await server([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('never'),
    ])
    const running = ctx.post(A, '/api/chat', send(ctx.id))
    await vi.waitFor(() => {
      expect(ctx.mock.doStreamCalls).toHaveLength(1)
    })
    const stopped = await ctx.post(A, `/api/chat/${ctx.id}/stop`, {})
    expect(await stopped.json()).toEqual({ stopped: true })
    expect(answers(ctx.store)[0]?.status).toBe('stopped')
    await (await running).text()
  })

  test('nothing running, a stale message id and another user', async () => {
    const ctx = await server([textStep('x')])
    expect(
      await (await ctx.post(A, `/api/chat/${ctx.id}/stop`, {})).json(),
    ).toEqual({ stopped: false })
    expect((await ctx.post(B, `/api/chat/${ctx.id}/stop`, {})).status).toBe(404)
    expect((await ctx.post(A, '/api/chat/not-a-uuid/stop', {})).status).toBe(
      404,
    )
  })

  test('a stale message id does not stop the turn and another user cannot stop it', async () => {
    slowMs = 300
    const ctx = await server([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('done'),
    ])
    const running = ctx.post(A, '/api/chat', send(ctx.id))
    await vi.waitFor(() => {
      expect(ctx.turns.isRunning(ctx.id)).toBe(true)
    })
    const stale = await ctx.post(A, `/api/chat/${ctx.id}/stop`, {
      messageId: 'old',
    })
    expect(await stale.json()).toEqual({ stopped: false })
    expect((await ctx.post(B, `/api/chat/${ctx.id}/stop`, {})).status).toBe(404)
    await (await running).text()
    expect(answers(ctx.store)[0]?.status).toBe('complete')
  })

  test('twenty stops in a row raise no unhandled rejection', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    try {
      for (let round = 0; round < 20; round += 1) {
        // a stop ends the tool call at once, so this delay is never waited out
        slowMs = 1000
        const ctx = await server([
          toolStep([{ name: 'lookup', input: { q: 'a' } }]),
          textStep('x'),
        ])
        const running = ctx.post(A, '/api/chat', send(ctx.id))
        // a call count only grows: a short turn cannot slip between two polls
        await vi.waitFor(() => {
          expect(ctx.mock.doStreamCalls).toHaveLength(1)
        })
        const stopped = await ctx.post(A, `/api/chat/${ctx.id}/stop`, {})
        expect(await stopped.json()).toEqual({ stopped: true })
        await (await running).text()
        await chat?.close()
        chat = undefined
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    } finally {
      process.off('unhandledRejection', onRejection)
    }
    expect(rejections).toEqual([])
  })
})

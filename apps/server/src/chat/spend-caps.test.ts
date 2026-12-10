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
import { messageRateGuard } from './rate-limit.ts'
import { chatSpendGuard } from './spend-guard.ts'
import { createFakeStore } from './test-data.ts'
import {
  scriptedModel,
  testClient,
  textStep,
  toolStep,
  type Step,
} from './test-model.ts'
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

const lookup = defineTool({
  name: 'lookup',
  description: 'Looks a value up.',
  input: z.object({ q: z.string() }),
  output: z.unknown(),
  handler: ({ q }) => ({ value: q }),
})

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

const DAY = new Date('2026-12-09T12:00:00Z')

async function server(
  steps: Step[],
  {
    dailyCap = 1,
    perHour = 60,
    clock = { now: DAY },
  }: { dailyCap?: number; perHour?: number; clock?: { now: Date } } = {},
) {
  const store = createFakeStore()
  const turns = createTurnRegistry()
  const mock = scriptedModel(steps)
  const client = testClient(mock)
  const caps = { dailyCap, monthlyCap: 10 }
  const turn: ChatTurnDeps = {
    logger,
    registry: turns,
    model: client,
    toolbox: { registry: createRegistry([lookup]), runtime: noRuntime },
    limits,
    instructions: 'SYSTEM',
    compaction: testCompaction(),
    serviceFor: data =>
      createConversationService({
        data,
        logger,
        turns,
        beforeUserMessage: messageRateGuard({
          data,
          limit: perHour,
          now: () => clock.now,
        }),
      }),
    hooks: ({ user, data }) =>
      chatSpendGuard({
        spentSince: since => data.modelCalls.spentSince(since),
        caps,
        now: () => clock.now,
        logger,
        userId: user.id,
      }),
  }
  chat = await startTestChat({
    routes: chatRoutes({ turn }),
    context: user => store.forUser(user.id),
  })
  const data = store.forUser(A.id)
  const { id } = await data.conversations.create()
  const url = chat.url
  const post = (conversationId: string, clientId: string, text = 'hi') =>
    fetch(`${url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...asUser(A) },
      body: JSON.stringify({ conversationId, message: { clientId, text } }),
    })
  return { store, mock, client, id, post, data, clock }
}

function answers(store: ReturnType<typeof createFakeStore>) {
  return store.allMessages().filter(m => m.role === 'assistant')
}

describe('the spend cap through POST /api/chat', () => {
  test('a user over the daily cap gets the reset message and the model is not called', async () => {
    const ctx = await server([textStep('never')])
    ctx.store.addSpend(A.id, 1, new Date('2026-12-09T08:00:00Z'))
    const body = await (await ctx.post(ctx.id, 'c1')).text()
    expect(body).toContain('"type":"error"')
    expect(body).toContain(
      "You have used today's $1.00 limit. It resets at 10 Dec 2026, 00:00 UTC.",
    )
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
    await vi.waitFor(() => {
      expect(answers(ctx.store)[0]?.status).toBe('error')
    })
    expect(answers(ctx.store)[0]?.parts).toContainEqual({
      type: 'data-turn-error',
      data: {
        code: 'spend_cap',
        message:
          "You have used today's $1.00 limit. It resets at 10 Dec 2026, 00:00 UTC.",
      },
    })
  })

  test('a turn whose first step crosses the cap ends after that step with its saved parts and the refusal', async () => {
    const ctx = await server(
      [
        toolStep([{ name: 'lookup', input: { q: 'a' } }]),
        textStep('never reached'),
      ],
      { dailyCap: 0.0002 },
    )
    ctx.store.addSpend(A.id, 0.0001, new Date('2026-12-09T08:00:00Z'))
    await (await ctx.post(ctx.id, 'c1')).text()
    await vi.waitFor(() => {
      expect(answers(ctx.store)[0]?.status).toBe('error')
    })
    expect(ctx.mock.doStreamCalls).toHaveLength(1)
    const [answer] = answers(ctx.store)
    expect(answer?.parts.some(p => p.type === 'tool-lookup')).toBe(true)
    expect(answer?.parts.at(-1)).toMatchObject({
      type: 'data-turn-error',
      data: { code: 'spend_cap' },
    })
  })

  test('after the reset time the same user is served', async () => {
    const clock = { now: DAY }
    const ctx = await server([textStep('Hello again')], { clock })
    ctx.store.addSpend(A.id, 1, new Date('2026-12-09T08:00:00Z'))
    expect(await (await ctx.post(ctx.id, 'c1')).text()).toContain('"error"')
    clock.now = new Date('2026-12-10T00:00:01Z')
    const body = await (await ctx.post(ctx.id, 'c2')).text()
    expect(body).toContain('Hello again')
    await vi.waitFor(() => {
      expect(answers(ctx.store).map(m => m.status)).toEqual([
        'error',
        'complete',
      ])
    })
  })

  test('summary and memory calls pass over the cap and are recorded on the user', async () => {
    const ctx = await server([textStep('x')])
    ctx.store.addSpend(A.id, 5, new Date('2026-12-09T08:00:00Z'))
    const bound = ctx.client.bind({
      record: ctx.data.modelCalls.recorder,
      scope: { userId: A.id },
    })
    ctx.mock.doGenerate = () =>
      Promise.resolve({
        content: [{ type: 'text', text: 'summary text' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      })
    for (const purpose of ['summary', 'memory'] as const) {
      const result = await bound.generate({ purpose, prompt: 'go' })
      expect(result.text).toBe('summary text')
    }
    expect(ctx.store.modelCalls()).toMatchObject([
      { purpose: 'summary', userId: A.id },
      { purpose: 'memory', userId: A.id },
    ])
  })
})

describe('the message rate limit through POST /api/chat', () => {
  test('the message after the limit is 429 with Retry-After, and nothing is stored for it', async () => {
    const ctx = await server([textStep('one')], { perHour: 2 })
    const at = new Date(DAY.getTime() - 30 * 60_000)
    ctx.store.addUserMessageAt(A.id, 'other', at)
    ctx.store.addUserMessageAt(A.id, 'other', at)
    const stored = ctx.store.allMessages().length
    const response = await ctx.post(ctx.id, 'c1')
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('1800')
    expect(await response.json()).toEqual({ error: 'rate_limited' })
    expect(ctx.store.allMessages()).toHaveLength(stored)
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
  })

  test('a repeat client id is not counted or checked', async () => {
    const ctx = await server([textStep('one')], { perHour: 2 })
    await (await ctx.post(ctx.id, 'c1')).text()
    await vi.waitFor(() => {
      expect(answers(ctx.store)[0]?.status).toBe('complete')
    })
    ctx.store.addUserMessageAt(A.id, 'other', DAY)
    const repeat = await ctx.post(ctx.id, 'c1')
    expect(repeat.status).toBe(409)
    expect(await repeat.json()).toEqual({ error: 'duplicate_message' })
  })
})

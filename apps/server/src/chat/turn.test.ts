import { createLogger, loadConfig } from '@poe2/core'
import { testCompaction } from './context/test-turns.ts'
import { createRegistry, defineTool } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import type { UIMessageChunk } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import type { ToolRuntime } from '../run-tool.ts'
import { ApiError } from './api.ts'
import type { ChatData } from './chat-data.ts'
import { createConversationService } from './conversation-service.ts'
import { chatLimits } from './limits.ts'
import type { ModelCallHooks } from './model-guard.ts'
import { ModelCallRefused } from './errors.ts'
import {
  scriptedModel,
  testClient,
  textStep,
  toolStep,
  withText,
  midStreamError,
  type Step,
} from './test-model.ts'
import { createBuildUserParts } from './paste-intake.ts'
import { createFakeStore } from './test-data.ts'
import { startChatTurn, type ChatTurnDeps } from './turn.ts'
import { createTurnRegistry } from './turn-registry.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}
const limits = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))
const user = { id: 'u1', role: 'member' as const }

let slow = 0
const lookup = defineTool({
  name: 'lookup',
  description: 'Looks a value up.',
  input: z.object({ q: z.string() }),
  output: z.unknown(),
  handler: async ({ q }) => {
    if (slow > 0) await new Promise(resolve => setTimeout(resolve, slow))
    return { value: q }
  },
})

function setup(
  steps: Step[],
  options: { hooks?: ModelCallHooks; title?: string } = {},
) {
  const store = createFakeStore()
  const turns = createTurnRegistry({ stopWaitMs: 2000 })
  const mock = scriptedModel(steps)
  if (options.title !== undefined) withText(mock, options.title)
  const deps: ChatTurnDeps = {
    logger,
    registry: turns,
    model: testClient(mock),
    toolbox: { registry: createRegistry([lookup]), runtime: noRuntime },
    limits,
    instructions: 'SYSTEM PROMPT',
    compaction: testCompaction(),
    serviceFor: data => createConversationService({ data, logger, turns }),
    ...(options.hooks && { hooks: () => options.hooks ?? {} }),
  }
  const data = store.forUser(user.id)
  return { store, turns, mock, deps, data }
}

async function newConversation(data: ChatData) {
  return data.conversations.create()
}

async function collect(events: ReadableStream<UIMessageChunk>) {
  const chunks: UIMessageChunk[] = []
  for await (const chunk of events as unknown as AsyncIterable<UIMessageChunk>) {
    chunks.push(chunk)
  }
  return chunks
}

async function send(
  ctx: ReturnType<typeof setup>,
  conversationId: string,
  message: { clientId: string; text: string } | undefined,
  data: ChatData = ctx.data,
) {
  const started = await startChatTurn(ctx.deps, {
    user,
    data,
    conversationId,
    ...(message && { message }),
  })
  const chunks = await collect(started.events)
  await started.finished
  await ctx.turns.settleBackground(1000)
  return chunks
}

function answers(store: ReturnType<typeof createFakeStore>) {
  return store.allMessages().filter(m => m.role === 'assistant')
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ApiError)
  return error as ApiError
}

describe('a long conversation', () => {
  test('the history sent after 21 user turns starts with the summary, and one summary call is recorded for the user', async () => {
    const ctx = setup([textStep('the final answer')])
    withText(ctx.mock, 'Goal: compare body armours.')
    const { id } = await ctx.data.conversations.create({ title: 'armour' })
    let parentId: string | undefined
    for (let n = 1; n <= 20; n += 1) {
      const ask = await ctx.data.messages.append({
        conversationId: id,
        role: 'user',
        parts: [{ type: 'text', text: `old question ${String(n)}` }],
        ...(parentId && { parentId }),
      })
      const answer = await ctx.data.messages.append({
        conversationId: id,
        role: 'assistant',
        parts: [{ type: 'text', text: `old answer ${String(n)}` }],
        parentId: ask?.message.id ?? '',
      })
      parentId = answer?.message.id
    }

    await send(ctx, id, { clientId: 'c21', text: 'the 21st question' })

    const prompt = ctx.mock.doStreamCalls[0]?.prompt ?? []
    expect(prompt[0]).toMatchObject({ role: 'system' })
    expect(JSON.stringify(prompt[1])).toContain(
      'Summary of the earlier conversation',
    )
    expect(JSON.stringify(prompt[1])).toContain('Goal: compare body armours.')
    expect(JSON.stringify(prompt)).not.toContain('old question 1 ')
    expect(JSON.stringify(prompt)).toContain('old question 20')
    expect(
      ctx.store.modelCalls().filter(row => row.purpose === 'summary'),
    ).toMatchObject([{ userId: user.id, conversationId: id }])
    const stored = ctx.store.allMessages().filter(m => m.role === 'user')
    expect(stored).toHaveLength(21)
  })

  test('a short conversation makes no summary call', async () => {
    const ctx = setup([textStep('hi')])
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'hello' })
    expect(
      ctx.store.modelCalls().filter(row => row.purpose === 'summary'),
    ).toEqual([])
  })
})

describe('a full turn', () => {
  test('is stored, with the tool call, the prompt, the cache marks and the scope of each model call', async () => {
    const ctx = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' }, id: 'call-1' }]),
      textStep('The value is a'),
    ])
    const { id } = await newConversation(ctx.data)
    const chunks = await send(ctx, id, { clientId: 'c1', text: 'what is a?' })

    const [answer] = answers(ctx.store)
    expect(answer?.status).toBe('complete')
    expect(answer?.parts.map(p => p.type)).toContain('tool-lookup')
    expect(chunks[0]).toMatchObject({ type: 'start', messageId: answer?.id })
    expect(ctx.store.toolCalls()).toMatchObject([
      { toolCallId: 'call-1', name: 'lookup', status: 'ok' },
    ])
    expect(ctx.store.allMessages().filter(m => m.role === 'user')).toHaveLength(
      1,
    )

    const first = ctx.mock.doStreamCalls[0]
    expect(first?.prompt[0]).toMatchObject({
      role: 'system',
      content: 'SYSTEM PROMPT',
      providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } },
    })
    expect(first?.prompt.at(-1)).toMatchObject({
      role: 'user',
      providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } },
    })
    expect(first?.tools?.map(tool => tool.name)).toEqual(['lookup'])
    for (const row of ctx.store.modelCalls()) {
      expect(row).toMatchObject({
        userId: user.id,
        conversationId: id,
        messageId: answer?.id,
      })
    }
    expect(ctx.turns.isRunning(id)).toBe(false)
  })

  test('a refusing beforeModelCall ends the turn with its message and code', async () => {
    const ctx = setup([textStep('never')], {
      hooks: {
        beforeModelCall: () => {
          throw new ModelCallRefused(
            'You have used today’s limit.',
            'spend_cap',
          )
        },
      },
    })
    const { id } = await newConversation(ctx.data)
    const chunks = await send(ctx, id, { clientId: 'c1', text: 'hi' })
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
    expect(chunks.find(chunk => chunk.type === 'error')).toMatchObject({
      errorText: 'You have used today’s limit.',
    })
    const [answer] = answers(ctx.store)
    expect(answer?.status).toBe('error')
    expect(answer?.parts).toContainEqual({
      type: 'data-turn-error',
      data: { code: 'spend_cap', message: 'You have used today’s limit.' },
    })
  })

  test('an error in mid-stream is stored with the partial text and an error code', async () => {
    const ctx = setup([midStreamError('Partial')])
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'hi' })
    const [answer] = answers(ctx.store)
    expect(answer?.status).toBe('error')
    expect(answer?.parts.some(p => p.type === 'text')).toBe(true)
    expect(answer?.parts.at(-1)?.type).toBe('data-turn-error')
  })
})

describe('what is refused before the stream starts', () => {
  test('another user, an unknown id and an archived conversation hold no slot and store nothing', async () => {
    const ctx = setup([textStep('x')])
    const { id } = await newConversation(ctx.data)
    ctx.store.archive(id, 's')
    const archived = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    )
    expect([archived.status, archived.code]).toEqual([409, 'archived'])
    const other = await refusal(
      startChatTurn(ctx.deps, {
        user: { id: 'u2', role: 'member' },
        data: ctx.store.forUser('u2'),
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    )
    expect(other.status).toBe(404)
    expect(ctx.store.allMessages()).toHaveLength(0)
    expect(ctx.turns.isRunning(id)).toBe(false)
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
  })

  test('a path with problems gives 500 conversation_damaged, no model call and no assistant row', async () => {
    const ctx = setup([textStep('x')])
    const { id } = await newConversation(ctx.data)
    const damaged: ChatData = {
      ...ctx.data,
      messages: {
        ...ctx.data.messages,
        readPath: () =>
          Promise.resolve({
            messages: [],
            problems: [{ messageId: 'm', reason: 'bad parts' }],
          }),
      },
    }
    const error = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: damaged,
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    )
    expect([error.status, error.code]).toEqual([500, 'conversation_damaged'])
    expect(answers(ctx.store)).toHaveLength(0)
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
    expect(ctx.turns.isRunning(id)).toBe(false)
  })

  test('a history that cannot be built gives 500, frees the slot and adds no assistant row', async () => {
    const ctx = setup([textStep('x')])
    ctx.deps.history = () => Promise.reject(new Error('boom'))
    const { id } = await newConversation(ctx.data)
    await expect(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    ).rejects.toThrow('boom')
    expect(answers(ctx.store)).toHaveLength(0)
    expect(ctx.turns.isRunning(id)).toBe(false)
  })

  test('shutting down gives 503 with Retry-After seconds', async () => {
    const ctx = setup([textStep('x')])
    const { id } = await newConversation(ctx.data)
    ctx.turns.beginShutdown()
    const error = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    )
    expect([error.status, error.retryAfterSeconds]).toEqual([503, 5])
  })

  test('a message that the rate guard refuses stores nothing and holds no slot', async () => {
    const ctx = setup([textStep('x')])
    ctx.deps.serviceFor = data =>
      createConversationService({
        data,
        logger,
        beforeUserMessage: () =>
          Promise.reject(new ApiError(429, 'rate_limited')),
      })
    const { id } = await newConversation(ctx.data)
    const error = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c', text: 'hi' },
      }),
    )
    expect(error.status).toBe(429)
    expect(ctx.store.allMessages()).toHaveLength(0)
    expect(ctx.turns.isRunning(id)).toBe(false)
  })
})

describe('one turn at a time', () => {
  test('a second message is refused 409 while the first runs, and another conversation runs at once', async () => {
    slow = 150
    const ctx = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('done'),
      textStep('other'),
    ])
    const one = await newConversation(ctx.data)
    const two = await newConversation(ctx.data)
    const first = await startChatTurn(ctx.deps, {
      user,
      data: ctx.data,
      conversationId: one.id,
      message: { clientId: 'c1', text: 'hi' },
    })
    const stored = ctx.store.allMessages().length
    const busy = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: one.id,
        message: { clientId: 'c2', text: 'again' },
      }),
    )
    expect([busy.status, busy.code]).toEqual([409, 'turn_running'])
    expect(ctx.store.allMessages()).toHaveLength(stored)
    const parallel = await startChatTurn(ctx.deps, {
      user,
      data: ctx.data,
      conversationId: two.id,
      message: { clientId: 'c3', text: 'hello' },
    })
    await Promise.all([collect(first.events), collect(parallel.events)])
    await Promise.all([first.finished, parallel.finished])
    expect(answers(ctx.store).map(m => m.status)).toEqual([
      'complete',
      'complete',
    ])
    slow = 0
  })

  test('a third parallel turn of one user is refused 429 before anything is stored, whatever the conversation', async () => {
    slow = 150
    const ctx = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('one'),
      toolStep([{ name: 'lookup', input: { q: 'b' } }]),
      textStep('two'),
    ])
    const ids = await Promise.all(
      [1, 2, 3].map(() => newConversation(ctx.data).then(c => c.id)),
    )
    const results = await Promise.allSettled(
      ids.map((id, index) =>
        startChatTurn(ctx.deps, {
          user,
          data: ctx.data,
          conversationId: id,
          message: { clientId: `c${String(index)}`, text: 'hi' },
        }),
      ),
    )
    const started = results.flatMap(r =>
      r.status === 'fulfilled' ? [r.value] : [],
    )
    const refused = results.flatMap(r =>
      r.status === 'rejected' ? [r.reason as ApiError] : [],
    )
    expect(started).toHaveLength(2)
    expect(refused.map(e => [e.status, e.code])).toEqual([
      [429, 'too_many_turns'],
    ])
    expect(ctx.store.allMessages().filter(m => m.role === 'user')).toHaveLength(
      2,
    )
    await Promise.all(started.map(s => collect(s.events)))
    await Promise.all(started.map(s => s.finished))
    slow = 0
  })

  test('a duplicate client id is refused when it has an answer and runs when it has none', async () => {
    const ctx = setup([textStep('one'), textStep('two')])
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'hi' })
    const duplicate = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c1', text: 'hi' },
      }),
    )
    expect([duplicate.status, duplicate.code]).toEqual([
      409,
      'duplicate_message',
    ])

    const lone = await newConversation(ctx.data)
    await ctx.data.messages.append({
      conversationId: lone.id,
      role: 'user',
      parts: [{ type: 'text', text: 'hi' }],
      clientId: 'c9',
    })
    await send(ctx, lone.id, { clientId: 'c9', text: 'hi' })
    expect(answers(ctx.store)).toHaveLength(2)
  })
})

describe('with no message', () => {
  test('answers the tail user message', async () => {
    const ctx = setup([textStep('answer')])
    const { id } = await newConversation(ctx.data)
    await ctx.data.messages.append({
      conversationId: id,
      role: 'user',
      parts: [{ type: 'text', text: 'hi' }],
    })
    await send(ctx, id, undefined)
    expect(answers(ctx.store).map(m => m.status)).toEqual(['complete'])
  })

  test('adopts an empty interrupted shell and flips it to streaming', async () => {
    const ctx = setup([textStep('fresh answer')])
    const service = createConversationService({ data: ctx.data, logger })
    const { id } = await newConversation(ctx.data)
    const sent = await service.appendUserMessage({
      conversationId: id,
      clientId: 'c1',
      text: 'hi',
    })
    const old = await ctx.data.messages.append({
      conversationId: id,
      parentId: sent.message.id,
      role: 'assistant',
      parts: [{ type: 'text', text: 'old' }],
    })
    const read = await service.regenerate({
      conversationId: id,
      messageId: old?.message.id ?? '',
    })
    const shell = read.path.at(-1)
    await send(ctx, id, undefined)
    const adopted = answers(ctx.store).find(m => m.id === shell?.id)
    expect(adopted?.status).toBe('complete')
    expect(adopted?.parts.some(p => p.type === 'text')).toBe(true)
    expect(answers(ctx.store)).toHaveLength(2)
  })

  test('a complete answer at the tail, or an empty conversation, is nothing to answer', async () => {
    const ctx = setup([textStep('x')])
    const empty = await newConversation(ctx.data)
    expect(
      (
        await refusal(
          startChatTurn(ctx.deps, {
            user,
            data: ctx.data,
            conversationId: empty.id,
          }),
        )
      ).code,
    ).toBe('nothing_to_answer')
    await send(ctx, empty.id, { clientId: 'c1', text: 'hi' })
    const error = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: empty.id,
      }),
    )
    expect([error.status, error.code]).toEqual([400, 'nothing_to_answer'])
    expect(ctx.turns.isRunning(empty.id)).toBe(false)
  })
})

describe('stop', () => {
  test('a stop during a tool call stores stopped without the unfinished tool part', async () => {
    slow = 300
    const ctx = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('never'),
    ])
    const { id } = await newConversation(ctx.data)
    const started = await startChatTurn(ctx.deps, {
      user,
      data: ctx.data,
      conversationId: id,
      message: { clientId: 'c1', text: 'hi' },
    })
    const reading = collect(started.events)
    await vi.waitFor(() => {
      expect(ctx.mock.doStreamCalls).toHaveLength(1)
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await ctx.turns.stop(id, 'user')).toBe(true)
    await reading
    const [answer] = answers(ctx.store)
    expect(answer?.status).toBe('stopped')
    expect(answer?.parts.some(p => p.type === 'tool-lookup')).toBe(false)
    expect(ctx.turns.isRunning(id)).toBe(false)
    slow = 0
  })

  test('a stop for shutdown stores interrupted', async () => {
    slow = 300
    const ctx = setup([toolStep([{ name: 'lookup', input: { q: 'a' } }])])
    const { id } = await newConversation(ctx.data)
    const started = await startChatTurn(ctx.deps, {
      user,
      data: ctx.data,
      conversationId: id,
      message: { clientId: 'c1', text: 'hi' },
    })
    const reading = collect(started.events)
    await vi.waitFor(() => {
      expect(ctx.mock.doStreamCalls).toHaveLength(1)
    })
    await ctx.turns.stop(id, 'shutdown')
    await reading
    expect(answers(ctx.store)[0]?.status).toBe('interrupted')
    slow = 0
  })

  test('the next message after a stopped answer gets an answer and the model sees no tool call without a result', async () => {
    slow = 300
    const ctx = setup([
      toolStep([{ name: 'lookup', input: { q: 'a' } }]),
      textStep('second answer'),
    ])
    const { id } = await newConversation(ctx.data)
    const started = await startChatTurn(ctx.deps, {
      user,
      data: ctx.data,
      conversationId: id,
      message: { clientId: 'c1', text: 'first' },
    })
    const reading = collect(started.events)
    await vi.waitFor(() => {
      expect(ctx.mock.doStreamCalls).toHaveLength(1)
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    await ctx.turns.stop(id, 'user')
    await reading
    slow = 0
    await send(ctx, id, { clientId: 'c2', text: 'second' })
    const request = ctx.mock.doStreamCalls[1]
    const content = JSON.stringify(request?.prompt)
    expect(content).not.toContain('tool-call')
    expect(content).toContain('second')
    expect(answers(ctx.store).map(m => m.status)).toEqual([
      'stopped',
      'complete',
    ])
  })
})

describe('the title', () => {
  test('the first saved answer sets the title from a title call', async () => {
    const ctx = setup([textStep('Use fire damage.')], { title: '"Boss tips"' })
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'how do I kill the boss?' })
    expect((await ctx.data.conversations.get(id))?.title).toBe('Boss tips')
    expect(ctx.store.modelCalls().map(row => row.purpose)).toEqual([
      'chat',
      'title',
    ])
    expect(ctx.store.modelCalls()[1]).toMatchObject({
      userId: user.id,
      conversationId: id,
    })
  })

  test('a title the user set is never replaced and makes no call', async () => {
    const ctx = setup([textStep('answer')], { title: 'Generated' })
    const { id } = await ctx.data.conversations.create({ title: 'Mine' })
    await send(ctx, id, { clientId: 'c1', text: 'hi' })
    expect((await ctx.data.conversations.get(id))?.title).toBe('Mine')
    expect(ctx.store.modelCalls().map(row => row.purpose)).toEqual(['chat'])
  })

  test('a failing title call falls back to the first words of the question', async () => {
    const ctx = setup([textStep('answer')])
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'what is the best sword?' })
    expect((await ctx.data.conversations.get(id))?.title).toBe(
      'what is the best sword?',
    )
  })

  test('an answer with no text makes no title call and falls back at once', async () => {
    const ctx = setup(
      [
        () => {
          throw new Error('provider down')
        },
      ],
      { title: 'Should not be used' },
    )
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: 'hello there' })
    expect(ctx.store.modelCalls().some(row => row.purpose === 'title')).toBe(
      false,
    )
    expect((await ctx.data.conversations.get(id))?.title).toBe('hello there')
  })
})

describe('a pasted item in the message', () => {
  const ITEM = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Doom Loop',
    'Sapphire Ring',
    '--------',
    'Item Level: 80',
    '--------',
    '+30% to Cold Resistance',
    '--------',
    'Note: ~b/o 1 div SELLERNOTE',
  ].join('\n')

  function withPaste(steps: Step[]) {
    const ctx = setup(steps)
    ctx.deps.serviceFor = data =>
      createConversationService({
        data,
        logger,
        turns: ctx.turns,
        buildUserParts: createBuildUserParts({
          store: data.pastedItems,
          limits: { maxItemChars: 8000, maxItems: 1 },
        }),
      })
    return ctx
  }

  test('the model is given the id, the header and the modifier lines, not the raw text, and the stored message keeps the raw text', async () => {
    const ctx = withPaste([textStep('Looks fine')])
    const { id } = await newConversation(ctx.data)
    await send(ctx, id, { clientId: 'c1', text: `is this good?\n\n${ITEM}` })

    const prompt = JSON.stringify(ctx.mock.doStreamCalls[0]?.prompt)
    expect(prompt).toContain('is this good?')
    expect(prompt).toContain('Doom Loop')
    expect(prompt).toContain('+30% to Cold Resistance')
    expect(prompt).toMatch(/Pasted item, id [0-9a-f-]{36}/)
    expect(prompt).not.toContain('Item Class:')
    expect(prompt).not.toContain('SELLERNOTE')

    const [stored] = ctx.store.allMessages().filter(m => m.role === 'user')
    expect(JSON.stringify(stored?.parts)).toContain('SELLERNOTE')
    expect(ctx.store.pastedItems()).toHaveLength(1)
  })

  test('a refused paste makes no model call and holds no slot', async () => {
    const ctx = withPaste([textStep('never')])
    const { id } = await newConversation(ctx.data)
    const error = await refusal(
      startChatTurn(ctx.deps, {
        user,
        data: ctx.data,
        conversationId: id,
        message: { clientId: 'c1', text: `${ITEM}\n\n${ITEM}` },
      }),
    )
    expect(error.status).toBe(400)
    expect(error.code).toBe('too-many-items')
    expect(ctx.mock.doStreamCalls).toHaveLength(0)
    expect(ctx.turns.isRunning(id)).toBe(false)
    expect(ctx.store.pastedItems()).toHaveLength(0)
  })
})

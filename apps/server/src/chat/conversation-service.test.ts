import { createLogger } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import { ApiError } from './api.ts'
import {
  createConversationService,
  LIST_LIMIT,
  MAX_CONVERSATIONS,
  type ConversationServiceOptions,
  type UserPartsResult,
} from './conversation-service.ts'
import { createBuildUserParts } from './paste-intake.ts'
import { messageRateGuard } from './rate-limit.ts'
import { createFakeStore } from './test-data.ts'
import { createTurnRegistry } from './turn-registry.ts'
import type { TurnControl } from './turn-control.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

function setup(options: Partial<ConversationServiceOptions> = {}) {
  const store = createFakeStore()
  const serviceFor = (userId: string, extra = options) =>
    createConversationService({
      data: store.forUser(userId),
      logger,
      ...extra,
    })
  return { store, a: serviceFor('user-a'), serviceFor }
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ApiError)
  return error as ApiError
}

function running(ids: string[]) {
  const stop = vi.fn((): Promise<boolean> => Promise.resolve(true))
  const turns: TurnControl = { isRunning: id => ids.includes(id), stop }
  return { turns, stop }
}

async function withAnswer(service: ReturnType<typeof setup>['a']) {
  const conversation = await service.create()
  const sent = await service.appendUserMessage({
    conversationId: conversation.id,
    clientId: 'c1',
    text: 'hello',
  })
  return { conversation, user: sent.message }
}

describe('create, list, read, rename and remove', () => {
  test('create with and without a title', async () => {
    const { a } = setup()
    const plain = await a.create()
    expect(plain.title).toBeNull()
    expect(plain.titleSetByUser).toBe(false)
    const named = await a.create({ title: 'Boss tips' })
    expect(named.title).toBe('Boss tips')
    expect(named.titleSetByUser).toBe(true)
  })

  test('list answers the newest activity first and only the own conversations', async () => {
    const { a, serviceFor } = setup()
    const first = await a.create()
    const second = await a.create()
    const other = await serviceFor('user-b').create()
    expect((await a.list()).map(c => c.id)).toEqual([second.id, first.id])
    await a.appendUserMessage({
      conversationId: first.id,
      clientId: 'x',
      text: 'hi',
    })
    expect((await a.list()).map(c => c.id)).toEqual([first.id, second.id])
    expect(await a.list()).not.toContainEqual(
      expect.objectContaining({ id: other.id }),
    )
  })

  test('list asks the data layer for the newest 200', async () => {
    const list = vi.fn(() => Promise.resolve([]))
    const store = createFakeStore()
    const data = store.forUser('user-a')
    const service = createConversationService({
      data: { ...data, conversations: { ...data.conversations, list } },
      logger,
    })
    await service.list()
    expect(list).toHaveBeenCalledWith({ limit: LIST_LIMIT })
    expect(LIST_LIMIT).toBe(200)
  })

  test('read answers the conversation along its current path with a status on each message', async () => {
    const { a } = setup()
    const { conversation, user } = await withAnswer(a)
    const read = await a.read(conversation.id)
    expect(read.path.map(m => m.id)).toEqual([user.id])
    expect(read.path[0]?.status).toBe('complete')
    expect(read.archived).toBe(false)
    expect(read.summary).toBeNull()
  })

  test('rename sets the title and the user-set flag; the same title is fine', async () => {
    const { a } = setup()
    const conversation = await a.create()
    const renamed = await a.rename(conversation.id, 'Boss tips')
    expect(renamed.title).toBe('Boss tips')
    expect(renamed.titleSetByUser).toBe(true)
    expect((await a.rename(conversation.id, 'Boss tips')).title).toBe(
      'Boss tips',
    )
  })

  test('remove deletes the conversation', async () => {
    const { a } = setup()
    const conversation = await a.create()
    await a.remove(conversation.id)
    expect((await refusal(a.read(conversation.id))).status).toBe(404)
  })
})

describe('a message sent twice with one client id', () => {
  test('is stored once and the repeat answers the first message', async () => {
    const { a, store } = setup()
    const conversation = await a.create()
    const input = { conversationId: conversation.id, clientId: 'c1', text: 'a' }
    const first = await a.appendUserMessage(input)
    const second = await a.appendUserMessage({ ...input, text: 'changed' })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.message.id).toBe(first.message.id)
    expect(second.message.parts).toEqual([{ type: 'text', text: 'a' }])
    expect(store.allMessages()).toHaveLength(1)
  })

  test('the same client id in two conversations stores two messages', async () => {
    const { a, store } = setup()
    const one = await a.create()
    const two = await a.create()
    for (const { id } of [one, two]) {
      await a.appendUserMessage({
        conversationId: id,
        clientId: 'c1',
        text: 'x',
      })
    }
    expect(store.allMessages()).toHaveLength(2)
  })

  test('the guard runs for a new message and not for a repeat', async () => {
    const guard = vi.fn(() => Promise.resolve())
    const { a } = setup({ beforeUserMessage: guard })
    const conversation = await a.create()
    const input = { conversationId: conversation.id, clientId: 'c1', text: 'a' }
    await a.appendUserMessage(input)
    await a.appendUserMessage(input)
    expect(guard).toHaveBeenCalledTimes(1)
  })

  test('two concurrent sends of one client id store one row and run the guard at most twice', async () => {
    const guard = vi.fn(() => Promise.resolve())
    const { a, store } = setup({ beforeUserMessage: guard })
    const conversation = await a.create()
    const input = { conversationId: conversation.id, clientId: 'c1', text: 'a' }
    await Promise.all([a.appendUserMessage(input), a.appendUserMessage(input)])
    expect(store.allMessages()).toHaveLength(1)
    expect(guard.mock.calls.length).toBeLessThanOrEqual(2)
  })

  test('a refusing guard stores nothing', async () => {
    const { a, store } = setup({
      beforeUserMessage: () =>
        Promise.reject(new ApiError(429, 'rate_limited')),
    })
    const conversation = await a.create()
    const error = await refusal(
      a.appendUserMessage({
        conversationId: conversation.id,
        clientId: 'c1',
        text: 'a',
      }),
    )
    expect(error.status).toBe(429)
    expect(store.allMessages()).toHaveLength(0)
  })

  test('buildUserParts turns the text into parts, and a refusal is a 400 with nothing stored', async () => {
    const buildUserParts = vi.fn(
      ({ text }: { text: string }): Promise<UserPartsResult> =>
        Promise.resolve(
          text === 'bad'
            ? { ok: false, error: 'paste-too-long' }
            : { ok: true, parts: [{ type: 'text', text: `[${text}]` }] },
        ),
    )
    const { a, store } = setup({ buildUserParts })
    const conversation = await a.create()
    const good = await a.appendUserMessage({
      conversationId: conversation.id,
      clientId: 'c1',
      text: 'ok',
    })
    expect(good.message.parts).toEqual([{ type: 'text', text: '[ok]' }])
    const error = await refusal(
      a.appendUserMessage({
        conversationId: conversation.id,
        clientId: 'c2',
        text: 'bad',
      }),
    )
    expect([error.status, error.code]).toEqual([400, 'paste-too-long'])
    expect(store.allMessages()).toHaveLength(1)
    await a.appendUserMessage({
      conversationId: conversation.id,
      clientId: 'c1',
      text: 'ok',
    })
    expect(buildUserParts).toHaveBeenCalledTimes(2)
  })
})

describe('edit and regenerate', () => {
  async function answered() {
    const ctx = setup()
    const { conversation, user } = await withAnswer(ctx.a)
    const answer = await ctx.store.forUser('user-a').messages.append({
      conversationId: conversation.id,
      parentId: user.id,
      role: 'assistant',
      parts: [{ type: 'text', text: 'hi' }],
    })
    return { ...ctx, conversation, user, answer: answer?.message }
  }

  test('edit adds a user sibling under the same parent and returns the new current path', async () => {
    const { a, conversation, user, store } = await answered()
    const read = await a.edit({
      conversationId: conversation.id,
      messageId: user.id,
      clientId: 'e1',
      text: 'changed',
    })
    expect(read.path).toHaveLength(1)
    expect(read.path[0]?.id).not.toBe(user.id)
    expect(read.path[0]?.parts).toEqual([{ type: 'text', text: 'changed' }])
    expect(read.path[0]?.parentId).toBe(user.parentId)
    expect(store.allMessages().some(m => m.id === user.id)).toBe(true)
  })

  test('a repeated edit client id adds one sibling', async () => {
    const { a, conversation, user, store } = await answered()
    const input = {
      conversationId: conversation.id,
      messageId: user.id,
      clientId: 'e1',
      text: 'changed',
    }
    await a.edit(input)
    await a.edit(input)
    expect(store.allMessages().filter(m => m.role === 'user')).toHaveLength(2)
  })

  test('regenerate adds an interrupted assistant shell under the same parent', async () => {
    const { a, conversation, user, answer } = await answered()
    const read = await a.regenerate({
      conversationId: conversation.id,
      messageId: answer?.id ?? '',
    })
    const last = read.path.at(-1)
    expect(read.path.map(m => m.role)).toEqual(['user', 'assistant'])
    expect(last?.id).not.toBe(answer?.id)
    expect(last?.parentId).toBe(user.id)
    expect(last?.parts).toEqual([])
    expect(last?.status).toBe('interrupted')
  })

  test('regenerate twice makes two shells', async () => {
    const { a, conversation, answer, store } = await answered()
    const input = {
      conversationId: conversation.id,
      messageId: answer?.id ?? '',
    }
    await a.regenerate(input)
    await a.regenerate(input)
    expect(
      store.allMessages().filter(m => m.role === 'assistant'),
    ).toHaveLength(3)
  })

  test('editing an assistant message or regenerating a user message is a wrong role', async () => {
    const { a, conversation, user, answer } = await answered()
    const edit = await refusal(
      a.edit({
        conversationId: conversation.id,
        messageId: answer?.id ?? '',
        clientId: 'e1',
        text: 'x',
      }),
    )
    const regenerate = await refusal(
      a.regenerate({ conversationId: conversation.id, messageId: user.id }),
    )
    expect([edit.status, edit.code]).toEqual([400, 'wrong_message_role'])
    expect([regenerate.status, regenerate.code]).toEqual([
      400,
      'wrong_message_role',
    ])
  })

  test('a message of another conversation of the same user is not found', async () => {
    const { a, user } = await answered()
    const other = await a.create()
    const error = await refusal(
      a.edit({
        conversationId: other.id,
        messageId: user.id,
        clientId: 'e1',
        text: 'x',
      }),
    )
    expect(error.status).toBe(404)
  })
})

describe('an archived conversation', () => {
  async function archived() {
    const ctx = setup()
    const { conversation, user } = await withAnswer(ctx.a)
    ctx.store.archive(conversation.id, 'They asked about boss tips.')
    return { ...ctx, conversation, user }
  }

  test('is read as archived with its summary and an empty path', async () => {
    const { a, conversation } = await archived()
    const read = await a.read(conversation.id)
    expect(read.archived).toBe(true)
    expect(read.summary).toBe('They asked about boss tips.')
    expect(read.path).toEqual([])
  })

  test('refuses every write but delete with 409 archived', async () => {
    const { a, conversation, user } = await archived()
    const writes = [
      a.rename(conversation.id, 'x'),
      a.edit({
        conversationId: conversation.id,
        messageId: user.id,
        clientId: 'e',
        text: 'x',
      }),
      a.regenerate({ conversationId: conversation.id, messageId: user.id }),
      a.appendUserMessage({
        conversationId: conversation.id,
        clientId: 'n',
        text: 'x',
      }),
    ]
    for (const write of writes) {
      const error = await refusal(write)
      expect([error.status, error.code]).toEqual([409, 'archived'])
    }
    await expect(a.remove(conversation.id)).resolves.toBeUndefined()
  })
})

describe('a running turn', () => {
  async function busy() {
    const store = createFakeStore()
    const plain = createConversationService({
      data: store.forUser('user-a'),
      logger,
    })
    const { conversation, user } = await withAnswer(plain)
    const { turns, stop } = running([conversation.id])
    const service = (userId: string) =>
      createConversationService({ data: store.forUser(userId), logger, turns })
    return { store, conversation, user, stop, service }
  }

  test('edit and regenerate answer 409 turn_running, rename works', async () => {
    const { service, conversation, user } = await busy()
    const a = service('user-a')
    for (const write of [
      a.edit({
        conversationId: conversation.id,
        messageId: user.id,
        clientId: 'e',
        text: 'x',
      }),
      a.regenerate({ conversationId: conversation.id, messageId: user.id }),
    ]) {
      const error = await refusal(write)
      expect([error.status, error.code]).toEqual([409, 'turn_running'])
    }
    expect((await a.rename(conversation.id, 'new')).title).toBe('new')
  })

  test('remove waits for stop once, then deletes', async () => {
    const { service, conversation, stop } = await busy()
    await service('user-a').remove(conversation.id)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(
      (await refusal(service('user-a').read(conversation.id))).status,
    ).toBe(404)
  })

  test('another user gets 404 and cannot stop the turn', async () => {
    const { service, conversation, user, stop } = await busy()
    const b = service('user-b')
    for (const call of [
      b.read(conversation.id),
      b.remove(conversation.id),
      b.rename(conversation.id, 'x'),
      b.edit({
        conversationId: conversation.id,
        messageId: user.id,
        clientId: 'e',
        text: 'x',
      }),
    ]) {
      expect((await refusal(call)).status).toBe(404)
    }
    expect(stop).not.toHaveBeenCalled()
  })

  test('a streaming message reads as interrupted when no turn runs and as streaming when one does', async () => {
    const { store, conversation, user } = await busy()
    const shell = await store.forUser('user-a').messages.append({
      conversationId: conversation.id,
      parentId: user.id,
      role: 'assistant',
      parts: [],
      status: 'streaming',
    })
    const statusOf = async (turns?: TurnControl) => {
      const service = createConversationService({
        data: store.forUser('user-a'),
        logger,
        ...(turns && { turns }),
      })
      return (await service.read(conversation.id)).path.map(m => m.status)
    }
    expect(shell?.created).toBe(true)
    expect(await statusOf()).toEqual(['complete', 'interrupted'])
    expect(await statusOf(running([conversation.id]).turns)).toEqual([
      'complete',
      'streaming',
    ])
  })
})

describe('pasted items in a sent message', () => {
  const ITEM = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Doom Loop',
    'Sapphire Ring',
    '--------',
    'Item Level: 80',
    '--------',
    '+30% to Cold Resistance',
  ].join('\n')

  function withIntake(extra: Partial<ConversationServiceOptions> = {}) {
    const store = createFakeStore()
    const data = store.forUser('user-a')
    const service = createConversationService({
      data,
      logger,
      buildUserParts: createBuildUserParts({
        store: data.pastedItems,
        limits: { maxItemChars: 8000, maxItems: 2 },
      }),
      ...extra,
    })
    return { store, service }
  }

  test('stores the item and the message together, keeping the pasted text for the user', async () => {
    const { store, service } = withIntake()
    const conversation = await service.create()
    const sent = await service.appendUserMessage({
      conversationId: conversation.id,
      clientId: 'c1',
      text: `is this good?\n\n${ITEM}`,
    })
    expect(store.pastedItems()).toHaveLength(1)
    const parts = sent.message.parts as {
      type: string
      data?: { text: string }
    }[]
    expect(parts.map(p => p.type)).toEqual(['text', 'data-pasted-item'])
    expect(parts[1]?.data?.text).toBe(ITEM)
  })

  test('a refused request stores no item: rate limit, archived, turn running', async () => {
    const limited = withIntake({
      beforeUserMessage: () =>
        Promise.reject(new ApiError(429, 'rate_limited')),
    })
    const first = await limited.service.create()
    await refusal(
      limited.service.appendUserMessage({
        conversationId: first.id,
        clientId: 'c1',
        text: ITEM,
      }),
    )
    expect(limited.store.pastedItems()).toHaveLength(0)

    const archived = withIntake()
    const second = await archived.service.create()
    archived.store.archive(second.id, 'summary')
    await refusal(
      archived.service.appendUserMessage({
        conversationId: second.id,
        clientId: 'c1',
        text: ITEM,
      }),
    )
    expect(archived.store.pastedItems()).toHaveLength(0)

    const busy = withIntake()
    const third = await busy.service.create()
    const turns = running([third.id]).turns
    const gated = createConversationService({
      data: busy.store.forUser('user-a'),
      logger,
      turns,
      buildUserParts: createBuildUserParts({
        store: busy.store.forUser('user-a').pastedItems,
        limits: { maxItemChars: 8000, maxItems: 2 },
      }),
    })
    await refusal(
      gated.edit({
        conversationId: third.id,
        messageId: '0190a1b2-0000-7000-8000-000000000001',
        clientId: 'c2',
        text: ITEM,
      }),
    )
    expect(busy.store.pastedItems()).toHaveLength(0)
  })

  test('a refused paste stores no message and no item', async () => {
    const { store, service } = withIntake()
    const conversation = await service.create()
    const error = await refusal(
      service.appendUserMessage({
        conversationId: conversation.id,
        clientId: 'c1',
        text: `${ITEM}\n\n${ITEM}\n\n${ITEM}`,
      }),
    )
    expect(error.status).toBe(400)
    expect(error.code).toBe('too-many-items')
    expect(store.pastedItems()).toHaveLength(0)
    expect((await service.read(conversation.id)).path).toHaveLength(0)
  })

  test('a repeated client id leaves one message', async () => {
    const { service } = withIntake()
    const conversation = await service.create()
    const send = () =>
      service.appendUserMessage({
        conversationId: conversation.id,
        clientId: 'same',
        text: ITEM,
      })
    await send()
    await send()
    expect((await service.read(conversation.id)).path).toHaveLength(1)
  })
})

describe('parallel sends of one user to different conversations', () => {
  test('the hourly limit holds exactly when the sends are serialised per user', async () => {
    const store = createFakeStore()
    const registry = createTurnRegistry()
    const serviceFor = (userId: string) =>
      createConversationService({
        data: store.forUser(userId),
        logger,
        serialise: task => registry.serialise(userId, task),
        beforeUserMessage: messageRateGuard({
          data: store.forUser(userId),
          limit: 3,
          now: () => new Date(Date.UTC(2026, 0, 1, 1)),
        }),
      })
    const user = serviceFor('user-a')
    const conversations = await Promise.all(
      Array.from({ length: 8 }, () => user.create()),
    )
    const results = await Promise.allSettled(
      conversations.map((conversation, index) =>
        serviceFor('user-a').appendUserMessage({
          conversationId: conversation.id,
          clientId: `c${String(index)}`,
          text: 'hi',
        }),
      ),
    )
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3)
    const refused = results.flatMap(r =>
      r.status === 'rejected' ? [r.reason as ApiError] : [],
    )
    expect(refused).toHaveLength(5)
    expect(refused.every(e => e.code === 'rate_limited')).toBe(true)
    expect(store.allMessages()).toHaveLength(3)
  })

  test('without the per-user serialising the same sends overshoot the limit', async () => {
    const store = createFakeStore()
    const make = () =>
      createConversationService({
        data: store.forUser('user-a'),
        logger,
        beforeUserMessage: messageRateGuard({
          data: store.forUser('user-a'),
          limit: 3,
          now: () => new Date(Date.UTC(2026, 0, 1, 1)),
        }),
      })
    const conversations = await Promise.all(
      Array.from({ length: 8 }, () => make().create()),
    )
    await Promise.allSettled(
      conversations.map((conversation, index) =>
        make().appendUserMessage({
          conversationId: conversation.id,
          clientId: `c${String(index)}`,
          text: 'hi',
        }),
      ),
    )
    expect(store.allMessages().length).toBeGreaterThan(3)
  })
})

describe('conversation count', () => {
  test('creating past MAX_CONVERSATIONS is 409 too_many_conversations, and another user is not affected', async () => {
    const { a, serviceFor } = setup()
    for (let i = 0; i < MAX_CONVERSATIONS; i += 1) await a.create()
    const error = await refusal(a.create())
    expect([error.status, error.code]).toEqual([409, 'too_many_conversations'])
    await expect(serviceFor('user-b').create()).resolves.toBeDefined()
  })
})

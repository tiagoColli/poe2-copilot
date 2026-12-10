import { createLogger, loadConfig, NOTED_HEADING } from '@poe2/core'
import { createRegistry } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { describe, expect, test } from 'vitest'
import type { ToolRuntime } from '../run-tool.ts'
import { testCompaction } from './context/test-turns.ts'
import type { EnsureSessionContextInput } from './context/ensure-session-context.ts'
import { createConversationService } from './conversation-service.ts'
import { chatLimits } from './limits.ts'
import { scriptedModel, testClient, textStep } from './test-model.ts'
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

type World = {
  now: Date
  league: { name: string; startsAt: Date | null } | undefined
  memories: { text: string; league: string | null }[]
  untold: { reviewIds: string[]; changes: { action: 'add'; text: string }[] }
  told: string[][]
}

function setup(steps = [textStep('one'), textStep('two'), textStep('three')]) {
  const store = createFakeStore()
  const data = store.forUser(user.id)
  const turns = createTurnRegistry({ stopWaitMs: 2000 })
  const mock = scriptedModel(steps)
  const world: World = {
    now: new Date('2026-12-09T12:00:00Z'),
    league: {
      name: 'Forbidden Rites',
      startsAt: new Date('2026-11-26T00:00:00Z'),
    },
    memories: [{ text: 'prefers melee', league: null }],
    untold: { reviewIds: [], changes: [] },
    told: [],
  }
  const blocks = new Map<string, unknown>()
  const ports: EnsureSessionContextInput['ports'] = {
    now: () => world.now,
    currentLeague: () =>
      Promise.resolve(
        world.league && {
          ...world.league,
          startsAtEstimated: false,
          gameVersion: null,
        },
      ),
    memories: { listLoadable: () => Promise.resolve(world.memories) },
    summaries: { latestExcept: () => Promise.resolve(undefined) },
    reviews: {
      untoldChanges: () => Promise.resolve(world.untold),
      markTold: ids => {
        world.told.push([...ids])
        world.untold = { reviewIds: [], changes: [] }
        return Promise.resolve(ids.length)
      },
    },
    conversations: {
      get: id => Promise.resolve({ sessionContext: blocks.get(id) ?? null }),
      setSessionContext: (id, value) => {
        if (blocks.has(id)) return Promise.resolve(false)
        blocks.set(id, value)
        return Promise.resolve(true)
      },
    },
  }
  const deps: ChatTurnDeps = {
    logger,
    registry: turns,
    model: testClient(mock),
    toolbox: { registry: createRegistry([]), runtime: noRuntime },
    limits,
    instructions: 'SYSTEM PROMPT',
    compaction: testCompaction(),
    serviceFor: d => createConversationService({ data: d, logger, turns }),
    sessionContext: { chars: 3000, portsFor: () => ports },
  }
  return { store, data, turns, mock, deps, world, blocks }
}

async function send(
  ctx: ReturnType<typeof setup>,
  conversationId: string,
  text: string,
  clientId = text,
) {
  const started = await startChatTurn(ctx.deps, {
    user,
    data: ctx.data,
    conversationId,
    message: { clientId, text },
  })
  const reader = started.events.getReader()
  while (!(await reader.read()).done) {
    // drain
  }
  await started.finished
  await ctx.turns.settleBackground(1000)
}

type Prompt = {
  role: string
  content: string | { type: string; text?: string }[]
}[]

function promptOf(ctx: ReturnType<typeof setup>, call: number): Prompt {
  return ctx.mock.doStreamCalls[call]?.prompt ?? []
}

function textOfContent(content: Prompt[number]['content']): string {
  return typeof content === 'string'
    ? content
    : content.map(part => part.text ?? '').join('')
}

describe('the background block in a turn', () => {
  test('the block is the first message after the system prompt and comes before the conversation', async () => {
    const ctx = setup()
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'hello')
    const prompt = promptOf(ctx, 0)
    expect(prompt.map(m => m.role)).toEqual(['system', 'user', 'user'])
    expect(textOfContent(prompt[1]?.content ?? '')).toContain(
      'Background for this conversation',
    )
    expect(textOfContent(prompt[1]?.content ?? '')).toContain('prefers melee')
    expect(textOfContent(prompt[2]?.content ?? '')).toContain('hello')
  })

  test('the block text is identical on every turn', async () => {
    const ctx = setup()
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'one')
    ctx.world.memories.push({ text: 'plays solo', league: null })
    await send(ctx, id, 'two')
    const first = textOfContent(promptOf(ctx, 0)[1]?.content ?? '')
    const second = textOfContent(promptOf(ctx, 1)[1]?.content ?? '')
    expect(second).toBe(first)
    expect(second).not.toContain('plays solo')
  })

  test('a new league day adds a short note to the newest message and not to the block', async () => {
    const ctx = setup()
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'one')
    ctx.world.now = new Date('2026-12-10T12:00:00Z')
    await send(ctx, id, 'two')
    const prompt = promptOf(ctx, 1)
    const note =
      '[Update since this chat began: league day 15 of Forbidden Rites]'
    expect(textOfContent(prompt[1]?.content ?? '')).not.toContain(
      'Update since',
    )
    expect(textOfContent(prompt.at(-1)?.content ?? '')).toContain(note)
    expect(JSON.stringify(prompt.slice(2, -1))).not.toContain('Update since')
    expect(
      promptOf(ctx, 0)
        .map(m => textOfContent(m.content))
        .join(),
    ).not.toContain('Update since')
  })

  test('the note is never stored with the message', async () => {
    const ctx = setup()
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'one')
    ctx.world.now = new Date('2026-12-10T12:00:00Z')
    await send(ctx, id, 'two')
    expect(JSON.stringify(ctx.store.allMessages())).not.toContain(
      'Update since',
    )
  })

  test('the block lists what was noted from the last chat and tells it once', async () => {
    const ctx = setup()
    ctx.world.untold = {
      reviewIds: ['r1'],
      changes: [{ action: 'add', text: 'plays solo' }],
    }
    const first = await ctx.data.conversations.create()
    await send(ctx, first.id, 'hello')
    const firstBlock = textOfContent(promptOf(ctx, 0)[1]?.content ?? '')
    expect(firstBlock).toContain(`${NOTED_HEADING}\n- added: "plays solo"`)
    expect(ctx.world.told).toEqual([['r1']])
    const second = await ctx.data.conversations.create()
    await send(ctx, second.id, 'hi again')
    expect(textOfContent(promptOf(ctx, 1)[1]?.content ?? '')).not.toContain(
      NOTED_HEADING,
    )
  })

  test('a later turn reuses the stored block', async () => {
    const ctx = setup()
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'hello')
    const stored = ctx.blocks.get(id)
    expect(stored).toBeDefined()
    ctx.world.memories = []
    await send(ctx, id, 'again')
    expect(ctx.blocks.get(id)).toBe(stored)
  })

  test('with a compaction summary the order is block, summary, recent turns', async () => {
    const ctx = setup()
    ctx.deps.history = () =>
      Promise.resolve([
        { role: 'user', content: 'SUMMARY OF EARLIER' },
        { role: 'user', content: 'recent question' },
      ])
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'recent question')
    const texts = promptOf(ctx, 0).map(m => textOfContent(m.content))
    expect(texts[1]).toContain('Background for this conversation')
    expect(texts[2]).toBe('SUMMARY OF EARLIER')
    expect(texts[3]).toBe('recent question')
  })

  test('without the dependency the request carries no block', async () => {
    const ctx = setup()
    delete ctx.deps.sessionContext
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'hello')
    expect(promptOf(ctx, 0).map(m => m.role)).toEqual(['system', 'user'])
  })

  test('a failing gather lets the turn go on without a block', async () => {
    const ctx = setup()
    ctx.world.league = undefined
    const portsFor = ctx.deps.sessionContext?.portsFor
    expect(portsFor).toBeDefined()
    ctx.deps.sessionContext = {
      chars: 3000,
      portsFor: request => ({
        ...(portsFor?.(request) as EnsureSessionContextInput['ports']),
        memories: { listLoadable: () => Promise.reject(new Error('db down')) },
      }),
    }
    const { id } = await ctx.data.conversations.create()
    await send(ctx, id, 'hello')
    expect(promptOf(ctx, 0).map(m => m.role)).toEqual(['system', 'user'])
    expect(ctx.blocks.size).toBe(0)
  })
})

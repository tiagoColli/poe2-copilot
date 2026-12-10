import type { Logger } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import {
  ensureSessionContext,
  type EnsureSessionContextInput,
} from './ensure-session-context.ts'
import type { SessionContextValue } from './session-context.ts'

const NOW = new Date('2026-12-09T12:00:00Z')

function logger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  } as unknown as Logger & { error: ReturnType<typeof vi.fn> }
}

function setup(
  stored: unknown = null,
  over: Partial<EnsureSessionContextInput['ports']> = {},
  path: EnsureSessionContextInput['path'] = [],
) {
  const state = { stored }
  const markTold = vi.fn(() => Promise.resolve(1))
  const setSessionContext = vi.fn((_id: string, value: unknown) => {
    if (state.stored !== null) return Promise.resolve(false)
    state.stored = value
    return Promise.resolve(true)
  })
  const log = logger()
  const ports: EnsureSessionContextInput['ports'] = {
    now: () => NOW,
    currentLeague: () => Promise.resolve(undefined),
    memories: { listLoadable: () => Promise.resolve([]) },
    summaries: { latestExcept: () => Promise.resolve(undefined) },
    reviews: {
      untoldChanges: () =>
        Promise.resolve({
          reviewIds: ['r1'],
          changes: [{ action: 'add', text: 'solo' }],
        }),
      markTold,
    },
    conversations: {
      get: () => Promise.resolve({ sessionContext: state.stored }),
      setSessionContext,
    },
    ...over,
  }
  const run = () =>
    ensureSessionContext({
      conversationId: 'c1',
      path,
      chars: 3000,
      ports,
      logger: log,
    })
  return { run, state, markTold, setSessionContext, log }
}

describe('ensureSessionContext', () => {
  test('a new conversation gets a block at its first turn and the noted changes are marked told', async () => {
    const { run, state, markTold } = setup()
    const value = await run()
    expect(value?.text).toContain('- added: "solo"')
    expect(state.stored).toEqual(value)
    expect(markTold).toHaveBeenCalledWith(['r1'])
  })

  test('a stored block is returned as is, with nothing read or written', async () => {
    const stored: SessionContextValue = {
      version: 1,
      text: 'kept',
      builtOn: '2026-12-01',
      league: null,
    }
    const listLoadable = vi.fn(() => Promise.resolve([]))
    const { run, setSessionContext, markTold } = setup(stored, {
      memories: { listLoadable },
    })
    expect(await run()).toEqual(stored)
    expect(listLoadable).not.toHaveBeenCalled()
    expect(setSessionContext).not.toHaveBeenCalled()
    expect(markTold).not.toHaveBeenCalled()
  })

  test('a conversation with an answer and no block gets none', async () => {
    const { run, setSessionContext } = setup(null, {}, [
      { role: 'user' },
      { role: 'assistant', status: 'complete' },
    ])
    expect(await run()).toBeUndefined()
    expect(setSessionContext).not.toHaveBeenCalled()
  })

  test('a failed first answer does not stop the block being built on the retry', async () => {
    const { run } = setup(null, {}, [
      { role: 'user' },
      { role: 'assistant', status: 'error' },
    ])
    expect(await run()).toBeDefined()
  })

  test('a malformed stored block gives none, logs the conversation and writes nothing', async () => {
    const { run, setSessionContext, log } = setup({ version: 9 })
    expect(await run()).toBeUndefined()
    expect(setSessionContext).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalledWith(
      { conversationId: 'c1' },
      expect.any(String),
    )
  })

  test('a failing gather gives none, stores nothing, marks nothing and logs the conversation', async () => {
    const { run, setSessionContext, markTold, log } = setup(null, {
      currentLeague: () => Promise.reject(new Error('db down')),
    })
    expect(await run()).toBeUndefined()
    expect(setSessionContext).not.toHaveBeenCalled()
    expect(markTold).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'c1' }),
      expect.any(String),
    )
  })

  test('stores the block with the texts of the memories it was built from', async () => {
    const { run, setSessionContext } = setup(null, {
      memories: {
        listLoadable: () =>
          Promise.resolve([
            { text: 'plays melee', league: null },
            { text: 'plays solo', league: 'Fate' },
          ]),
      },
    })
    await run()
    expect(setSessionContext).toHaveBeenCalledWith('c1', expect.anything(), [
      'plays melee',
      'plays solo',
    ])
  })

  test('a lost race returns the stored block and does not mark again', async () => {
    const winner: SessionContextValue = {
      version: 1,
      text: 'winner',
      builtOn: '2026-12-09',
      league: null,
    }
    const reads = [{ sessionContext: null }, { sessionContext: winner }]
    const { run, markTold } = setup(null, {
      conversations: {
        get: () => Promise.resolve(reads.shift()),
        setSessionContext: () => Promise.resolve(false),
      },
    })
    expect(await run()).toEqual(winner)
    expect(markTold).not.toHaveBeenCalled()
  })

  test('no untold changes means no markTold', async () => {
    const { run, markTold } = setup(null, {
      reviews: {
        untoldChanges: () => Promise.resolve({ reviewIds: [], changes: [] }),
        markTold: () => Promise.resolve(0),
      },
    })
    await run()
    expect(markTold).not.toHaveBeenCalled()
  })

  test('a failing markTold still returns the stored block', async () => {
    const { run, log } = setup(null, {
      reviews: {
        untoldChanges: () =>
          Promise.resolve({ reviewIds: ['r1'], changes: [] }),
        markTold: () => Promise.reject(new Error('x')),
      },
    })
    expect(await run()).toBeDefined()
    expect(log.error).toHaveBeenCalled()
  })
})

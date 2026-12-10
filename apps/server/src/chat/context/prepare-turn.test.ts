import type { SummarizeResult } from '@poe2/model'
import type { ChatSettings } from '@poe2/core'
import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import type { UIMessage } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import {
  CHAT_COMPACT_TIMEOUT_MS,
  createCompactionAttempts,
  prepareTurn,
  type Summarizer,
} from './prepare-turn.ts'
import { SUMMARY_PREFIX } from './prepare-history.ts'
import { conversation } from './test-turns.ts'

const settings: ChatSettings = {
  CHAT_COMPACT_TOKENS: 40_000,
  CHAT_COMPACT_TURNS: 20,
  CHAT_KEEP_TURNS: 6,
  CHAT_COMPACT_MIN_FOLD: 3,
}

type Stored = {
  summary: string | null
  boundaryId: string | null
  compactedAt: Date | null
}

function setup(
  options: {
    stored?: Stored
    tokens?: number
    summarize?: Summarizer
    now?: () => number
    timeoutMs?: number
    signal?: AbortSignal
  } = {},
) {
  let stored: Stored = options.stored ?? {
    summary: null,
    boundaryId: null,
    compactedAt: null,
  }
  const saved: { summary: string; boundaryMessageId: string }[] = []
  const summarize: Summarizer =
    options.summarize ??
    vi.fn(() => Promise.resolve({ ok: true, text: 'NOTES' } as const))
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const attempts = createCompactionAttempts({ now: options.now ?? Date.now })
  const lastTokens = vi.fn(() => Promise.resolve(options.tokens))
  const run = (path: UIMessage[]) =>
    prepareTurn({
      conversationId: 'c1',
      path,
      settings,
      data: {
        conversations: {
          getCompaction: () => Promise.resolve(stored),
          saveCompaction: (_id, input) => {
            saved.push(input)
            stored = {
              summary: input.summary,
              boundaryId: input.boundaryMessageId,
              compactedAt: new Date(),
            }
            return Promise.resolve(true)
          },
        },
        modelCalls: { lastChatPromptTokens: lastTokens },
      },
      summarize,
      attempts,
      logger,
      signal: options.signal ?? new AbortController().signal,
      ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    })
  return { run, saved, summarize, out, lastTokens }
}

const text = (history: unknown) => JSON.stringify(history)

describe('prepareTurn', () => {
  test('under the limits nothing is summarised and the stored summary is reused', async () => {
    const { run, summarize } = setup({
      stored: {
        summary: 'OLD NOTES',
        boundaryId: 'a3',
        compactedAt: new Date(),
      },
      tokens: 10_000,
    })
    const { history, reason } = await run(conversation(10))
    expect(summarize).not.toHaveBeenCalled()
    expect(reason).toBeUndefined()
    expect(text(history)).toContain(`${SUMMARY_PREFIX}\\nOLD NOTES`)
  })

  test('over the token limit a summary is made once, saved with the right boundary, and used', async () => {
    const { run, saved, summarize } = setup({ tokens: 45_000 })
    const { history, reason } = await run(conversation(9))
    expect(reason).toBe('tokens')
    expect(summarize).toHaveBeenCalledTimes(1)
    expect(saved).toEqual([{ summary: 'NOTES', boundaryMessageId: 'a3' }])
    expect(text(history)).toContain('NOTES')
    expect(text(history)).not.toContain('question 3')
  })

  test('over the turn limit likewise', async () => {
    const { run, saved } = setup({ tokens: 1000 })
    const { reason } = await run(conversation(20))
    expect(reason).toBe('turns')
    expect(saved).toHaveLength(1)
    expect(saved[0]?.boundaryMessageId).toBe('a14')
  })

  test('asks the summarizer for the folded messages, the previous summary and the loaded skills', async () => {
    const summarize = vi.fn<Summarizer>(() =>
      Promise.resolve({ ok: true, text: 'NOTES' }),
    )
    const path = conversation(9)
    const load = path[1]
    if (load === undefined) throw new Error('fixture')
    load.parts = [
      {
        type: 'tool-load_skill',
        toolCallId: 'c',
        state: 'output-available',
        input: { name: 'economy' },
        output: { name: 'economy', found: true },
      },
      { type: 'text', text: 'ok' },
    ]
    const { run } = setup({ tokens: 45_000, summarize })
    await run(path)
    const input = summarize.mock.calls[0]?.[0]
    expect(input?.messages).toHaveLength(6)
    expect(input?.previousSummary).toBeUndefined()
    expect(input?.loadedSkills).toEqual(['economy'])
    expect(input?.signal).toBeInstanceOf(AbortSignal)
  })

  test('two turns in a row after a compaction call the summarizer once', async () => {
    const { run, summarize } = setup({ tokens: 45_000 })
    await run(conversation(9))
    await run(conversation(9))
    expect(summarize).toHaveBeenCalledTimes(1)
  })

  test('a rejected summary stores nothing and sends the stubbed full history', async () => {
    const summarize = vi.fn<Summarizer>(() =>
      Promise.resolve({ ok: false, issues: ['digit'] } as SummarizeResult),
    )
    const { run, saved, out } = setup({ tokens: 45_000, summarize })
    const { history, reason } = await run(conversation(9))
    expect(saved).toEqual([])
    expect(reason).toBeUndefined()
    expect(text(history)).toContain('question 1')
    expect(out.text()).toContain('digit')
    expect(out.text()).not.toContain('question')
  })

  test('does not retry a double rejection for 5 turns or 10 minutes', async () => {
    let clock = 0
    const summarize = vi.fn<Summarizer>(() =>
      Promise.resolve({ ok: false, issues: ['digit'] } as SummarizeResult),
    )
    const { run } = setup({ tokens: 45_000, summarize, now: () => clock })
    await run(conversation(9))
    await run(conversation(10))
    await run(conversation(11))
    expect(summarize).toHaveBeenCalledTimes(1)
    await run(conversation(14))
    expect(summarize).toHaveBeenCalledTimes(2)
    clock += 11 * 60_000
    await run(conversation(15))
    expect(summarize).toHaveBeenCalledTimes(3)
  })

  test('a summarizer that never answers lets the turn start after the budget', async () => {
    const summarize: Summarizer = () => new Promise(() => undefined)
    const { run, saved } = setup({ tokens: 45_000, summarize, timeoutMs: 30 })
    const started = Date.now()
    const { history } = await run(conversation(9))
    expect(Date.now() - started).toBeLessThan(2000)
    expect(saved).toEqual([])
    expect(text(history)).toContain('question 1')
  })

  test('the budget is 20 seconds', () => {
    expect(CHAT_COMPACT_TIMEOUT_MS).toBe(20_000)
  })

  test('a stop or shutdown during it aborts it and falls back', async () => {
    const controller = new AbortController()
    const summarize: Summarizer = () => new Promise(() => undefined)
    const { run, saved } = setup({
      tokens: 45_000,
      summarize,
      signal: controller.signal,
    })
    const pending = run(conversation(9))
    controller.abort(new Error('shutdown'))
    const { history } = await pending
    expect(saved).toEqual([])
    expect(text(history)).toContain('question 1')
  })

  test('a stop is not remembered as a failure', async () => {
    const controller = new AbortController()
    const summarize = vi.fn<Summarizer>(() => new Promise(() => undefined))
    const { run } = setup({
      tokens: 45_000,
      summarize,
      signal: controller.signal,
    })
    const pending = run(conversation(9))
    controller.abort()
    await pending
    const again = setup({ tokens: 45_000 })
    await again.run(conversation(9))
    expect(again.summarize).toHaveBeenCalledTimes(1)
  })

  test('a summarizer error falls back the same way', async () => {
    const summarize: Summarizer = () =>
      Promise.reject(new Error('provider down'))
    const { run, saved, out } = setup({ tokens: 45_000, summarize })
    const { history } = await run(conversation(9))
    expect(saved).toEqual([])
    expect(text(history)).toContain('question 1')
    expect(out.text()).toContain('compaction failed')
  })

  test('makes no call with nothing to fold or fewer than 3 turns to move', async () => {
    const { run, summarize } = setup({ tokens: 45_000 })
    await run(conversation(6))
    await run(conversation(8))
    expect(summarize).not.toHaveBeenCalled()
  })

  test('ignores a size from a stopped compaction turn: the token reader gets the time of the last compaction', async () => {
    const compactedAt = new Date('2026-12-09T10:00:00Z')
    const { run, lastTokens } = setup({
      stored: { summary: 'S', boundaryId: 'a3', compactedAt },
    })
    await run(conversation(10))
    expect(lastTokens).toHaveBeenCalledWith('c1', {
      pathMessageIds: expect.arrayContaining(['u1', 'a10']) as string[],
      after: compactedAt,
    })
  })

  test('reads the size from the start when the stored boundary is off the path', async () => {
    const { run, lastTokens } = setup({
      stored: {
        summary: 'S',
        boundaryId: 'gone',
        compactedAt: new Date('2026-12-09T10:00:00Z'),
      },
    })
    await run(conversation(3))
    expect(lastTokens).toHaveBeenCalledWith('c1', {
      pathMessageIds: expect.any(Array) as string[],
      after: null,
    })
  })
})

describe('createCompactionAttempts', () => {
  test('blocks until 5 more user turns or 10 minutes', () => {
    let clock = 0
    const attempts = createCompactionAttempts({ now: () => clock })
    attempts.failed('c', 10)
    expect(attempts.blocked('c', 14)).toBe(true)
    expect(attempts.blocked('c', 15)).toBe(false)
    expect(attempts.blocked('other', 10)).toBe(false)
    clock = 10 * 60_000 - 1
    expect(attempts.blocked('c', 11)).toBe(true)
    clock = 10 * 60_000
    expect(attempts.blocked('c', 11)).toBe(false)
  })
})

import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import type { DueConversation } from '@poe2/db/system'
import { describe, expect, test, vi } from 'vitest'
import { FinalJobError, type JobContext } from './define.ts'
import { jobs } from './index.ts'
import {
  MAX_FAILURES,
  RUN_DEADLINE_MS,
  summarizeConversations,
  summarizeConversationsJob,
  type SummaryJobDeps,
} from './summarize-conversations.ts'
import { testJobContext } from './test-context.ts'

type Message = Awaited<ReturnType<SummaryJobDeps['read']>>['messages'][number]

const text = (
  role: 'user' | 'assistant',
  value: string,
  id = value,
): Message => ({
  id,
  role,
  parts: [{ type: 'text', text: value }],
})

const turn = (ask: string, answer: string): Message[] => [
  text('user', ask),
  text('assistant', answer),
]

class Unavailable extends Error {
  override name = 'ModelUnavailableError'
}

function due(n: number): DueConversation[] {
  return Array.from({ length: n }, (_, i) => ({
    conversationId: `c${String(i + 1)}`,
    userId: `u${String(i + 1)}`,
    newestAt: `2026-12-09 10:00:00.00000${String(i + 1)}+00`,
  }))
}

function setup(
  options: {
    due?: DueConversation[]
    paths?: Record<string, Message[]>
    answers?: (string | Error | { text: string; finishReason: string })[]
    compaction?: Awaited<ReturnType<SummaryJobDeps['read']>>['compaction']
    now?: () => number
    signal?: AbortSignal
    afterSummary?: SummaryJobDeps['afterSummary']
    logger?: JobContext['logger']
    settings?: JobContext['settings']
  } = {},
) {
  const requests: { purpose?: string; scope?: unknown; prompt?: unknown }[] = []
  let call = 0
  const generate = vi.fn((request: (typeof requests)[number]) => {
    requests.push(request)
    const answer = options.answers?.[call] ?? 'Goal: compare armour.'
    call += 1
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(typeof answer === 'string' ? { text: answer } : answer)
  })
  const model = {
    generate,
    stream: () => {
      throw new Error('not used')
    },
    lookupGeneration: () => Promise.reject(new Error('not used')),
  } as unknown as JobContext['model']
  const ctx = testJobContext({
    model,
    ...(options.signal && { signal: options.signal }),
    ...(options.logger && { logger: options.logger }),
    ...(options.settings && { settings: options.settings }),
  })
  const saved: Parameters<SummaryJobDeps['save']>[0][] = []
  const findDue = vi.fn(() => Promise.resolve(options.due ?? due(2)))
  const deps: SummaryJobDeps = {
    findDue,
    save: input => {
      saved.push(input)
      return Promise.resolve(true)
    },
    read: (_user, conversationId) =>
      Promise.resolve({
        messages: options.paths?.[conversationId] ?? turn('hi', 'hello'),
        problems: 0,
        compaction: options.compaction,
      }),
    now: options.now ?? (() => 0),
    attempts: new Map(),
    ...(options.afterSummary && { afterSummary: options.afterSummary }),
  }
  return { ctx, deps, saved, requests, generate, findDue }
}

describe('the memory step', () => {
  test('runs once after the summarising loop and a throwing step never changes the outcome', async () => {
    const reviewMemories = vi.fn(() => Promise.reject(new Error('boom')))
    const { ctx, deps } = setup({ due: due(1) })
    const result = await summarizeConversations(ctx, {
      ...deps,
      reviewMemories,
    })
    expect(reviewMemories).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ saved: 1, failed: 0 })
    const events = (await ctx.closeRun()).events
    expect(events).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        step: 'memory',
        data: { errorName: 'Error' },
      }),
    )
  })

  test('still runs when no conversation is due', async () => {
    const reviewMemories = vi.fn(() => Promise.resolve())
    const { ctx, deps } = setup({ due: [] })
    await summarizeConversations(ctx, { ...deps, reviewMemories })
    expect(reviewMemories).toHaveBeenCalledTimes(1)
  })
})

describe('the summarize-conversations job', () => {
  test('is hourly, keeps a run log, starts no job per conversation and is in the job list', () => {
    expect(summarizeConversationsJob.cron).toBe('0 * * * *')
    expect(summarizeConversationsJob.runLog).toBeUndefined()
    expect(summarizeConversationsJob.chat).toBeUndefined()
    expect(jobs.get('summarize-conversations')).toBe(summarizeConversationsJob)
  })

  test('asks for conversations quiet for the setting and limits the batch', async () => {
    const { ctx, deps, findDue } = setup({
      due: [],
      now: () => Date.UTC(2026, 11, 9, 12, 0),
      settings: {
        CHAT_SUMMARY_QUIET_MINUTES: 45,
        CHAT_SUMMARY_BATCH: 4,
        CHAT_RETENTION_DAYS: 30,
        CHAT_PURGE_GRACE_DAYS: 14,
        MEMORY_MAX_PROPOSALS: 5,
        MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
        MEMORY_MAX_ENTRIES: 20,
      },
    })
    await summarizeConversations(ctx, deps)
    expect(findDue).toHaveBeenCalledWith({
      quietBefore: new Date(Date.UTC(2026, 11, 9, 11, 15)),
      limit: 4,
      skip: [],
    })
  })

  test('conversations that stay unsummarisable do not starve a newer one', async () => {
    const all = due(11)
    const stuck = Object.fromEntries(
      all
        .slice(0, 10)
        .map(c => [
          c.conversationId,
          [text('user', 'only a question', `q-${c.conversationId}`)],
        ]),
    )
    const { ctx, deps, saved } = setup({ paths: stuck })
    deps.findDue = ({ limit, skip }) =>
      Promise.resolve(
        all
          .filter(
            c =>
              !skip.some(
                s =>
                  s.conversationId === c.conversationId &&
                  s.newestAt === c.newestAt,
              ),
          )
          .slice(0, limit),
      )
    const result = await summarizeConversations(ctx, deps)
    expect(saved.map(s => s.conversationId)).toEqual(['c11'])
    expect(result).toMatchObject({ saved: 1, skipped: 10, failed: 0 })
  })

  test('does not store a summary the model cut off at the length limit', async () => {
    const cut = { text: 'Goal: compare arm', finishReason: 'length' }
    const { ctx, deps, saved, generate } = setup({
      due: due(1),
      answers: [cut, cut],
    })
    const result = await summarizeConversations(ctx, deps)
    expect(saved).toEqual([])
    expect(generate).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ saved: 0, skipped: 1 })
  })

  test('hands the conversations given up on to findDue, with the newest message they failed on', async () => {
    const first = setup({
      due: due(1),
      answers: Array.from({ length: 5 }, () => new Error('boom')),
    })
    for (let run = 0; run < MAX_FAILURES; run += 1) {
      await expect(
        summarizeConversations(first.ctx, first.deps),
      ).rejects.toBeInstanceOf(FinalJobError)
    }
    first.findDue.mockClear()
    await summarizeConversations(first.ctx, first.deps)
    expect(first.findDue).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: [
          {
            conversationId: 'c1',
            newestAt: '2026-12-09 10:00:00.000001+00',
          },
        ],
      }),
    )
  })

  test('summarises the due conversations in one run and sends no job', async () => {
    const { ctx, deps, saved, generate } = setup()
    const send = vi.fn()
    const result = await summarizeConversations({ ...ctx, send }, deps)
    expect(result).toEqual({ fetched: 2, saved: 2, skipped: 0, failed: 0 })
    expect(saved).toMatchObject([
      { conversationId: 'c1', userId: 'u1', summary: 'Goal: compare armour.' },
      { conversationId: 'c2', userId: 'u2' },
    ])
    expect(generate).toHaveBeenCalledTimes(2)
    expect(send).not.toHaveBeenCalled()
    const stored = await ctx.closeRun()
    expect(stored.run).toMatchObject({ fetched: 2, upserted: 2 })
  })

  test('stores the time of the newest message as it was read, not a Date', async () => {
    const { ctx, deps, saved } = setup({ due: due(1) })
    await summarizeConversations(ctx, deps)
    expect(saved[0]?.coveredUntil).toBe('2026-12-09 10:00:00.000001+00')
  })

  test('calls the model function with the purpose summary and the user and conversation', async () => {
    const { ctx, deps, requests } = setup({ due: due(1) })
    await summarizeConversations(ctx, deps)
    expect(requests[0]).toMatchObject({
      purpose: 'summary',
      scope: { userId: 'u1', conversationId: 'c1' },
    })
  })

  test('counts nothing and calls no model when no conversation is due', async () => {
    const { ctx, deps, generate } = setup({ due: [] })
    expect(await summarizeConversations(ctx, deps)).toEqual({
      fetched: 0,
      saved: 0,
      skipped: 0,
      failed: 0,
    })
    expect(generate).not.toHaveBeenCalled()
    expect((await ctx.closeRun()).run.status).toBe('succeeded')
  })

  test('stops the batch quietly when the model is unavailable', async () => {
    const { ctx, deps, saved, generate } = setup({
      due: due(3),
      answers: [new Unavailable('no key')],
    })
    const result = await summarizeConversations(ctx, deps)
    expect(generate).toHaveBeenCalledTimes(1)
    expect(saved).toEqual([])
    expect(result).toMatchObject({ saved: 0, skipped: 3, failed: 0 })
    const stored = await ctx.closeRun()
    expect(stored.events.filter(e => e.level === 'info')).toHaveLength(1)
    expect(stored.run.status).toBe('succeeded')
  })

  test('does not count a missing key against the conversation', async () => {
    const first = setup({ due: due(1), answers: [new Unavailable('no key')] })
    await summarizeConversations(first.ctx, first.deps)
    expect(first.deps.attempts.size).toBe(0)
  })

  test('skips a conversation that throws and goes on with the others', async () => {
    const { ctx, deps, saved } = setup({
      due: due(3),
      answers: ['Goal: one.', new Error('boom'), 'Goal: three.'],
    })
    const result = await summarizeConversations(ctx, deps)
    expect(saved.map(s => s.conversationId)).toEqual(['c1', 'c3'])
    expect(result).toMatchObject({ saved: 2, failed: 1 })
    const events = (await ctx.closeRun()).events
    expect(events).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        data: { conversationId: 'c2', errorName: 'Error' },
      }),
    )
  })

  test('fails the run when every attempted conversation throws', async () => {
    const { ctx, deps } = setup({
      due: due(2),
      answers: [new Error('a'), new Error('b')],
    })
    await expect(summarizeConversations(ctx, deps)).rejects.toBeInstanceOf(
      FinalJobError,
    )
  })

  test('stores nothing when the digit check fails twice, and says only which kind', async () => {
    const { ctx, deps, saved, generate } = setup({
      due: due(1),
      answers: ['Divine is 150 chaos.', 'Still 150 chaos.'],
    })
    const result = await summarizeConversations(ctx, deps)
    expect(saved).toEqual([])
    expect(generate).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ saved: 0, skipped: 1, failed: 0 })
    const events = (await ctx.closeRun()).events
    expect(events).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        data: { conversationId: 'c1', issues: ['digit'] },
      }),
    )
    expect(JSON.stringify(events)).not.toContain('150')
  })

  test('keeps a number the user typed and rejects one that only a tool result held', async () => {
    const path = [text('user', 'budget 5 divines'), text('assistant', 'ok')]
    const ok = setup({
      due: due(1),
      paths: { c1: path },
      answers: ['Budget is 5 divines.'],
    })
    await summarizeConversations(ok.ctx, ok.deps)
    expect(ok.saved).toHaveLength(1)
    const bad = setup({
      due: due(1),
      paths: { c1: path },
      answers: ['Divine is 150 chaos.', 'Divine is 150 chaos.'],
    })
    await summarizeConversations(bad.ctx, bad.deps)
    expect(bad.saved).toEqual([])
  })

  test('sends the stored compaction summary and only the messages after its boundary', async () => {
    const { ctx, deps, requests } = setup({
      due: due(1),
      paths: {
        c1: [
          ...turn('old question', 'old answer'),
          ...turn('new question', 'new answer'),
        ],
      },
      compaction: {
        summary: 'EARLIER NOTES',
        boundaryId: 'old answer',
      },
    })
    await summarizeConversations(ctx, deps)
    const prompt = String(requests[0]?.prompt)
    expect(prompt).toContain('EARLIER NOTES')
    expect(prompt).toContain('new question')
    expect(prompt).not.toContain('old question')
  })

  test('stops starting conversations once the signal fires, keeping the first', async () => {
    const controller = new AbortController()
    const { ctx, deps, saved, generate } = setup({
      due: due(3),
      signal: controller.signal,
    })
    generate.mockImplementationOnce(() => {
      controller.abort()
      return Promise.resolve({ text: 'Goal: one.' })
    })
    await summarizeConversations(ctx, deps)
    expect(saved.map(s => s.conversationId)).toEqual(['c1'])
    expect(generate).toHaveBeenCalledTimes(1)
  })

  test('stops starting conversations after 600 seconds', async () => {
    let clock = 0
    const { ctx, deps, saved, generate } = setup({
      due: due(3),
      now: () => clock,
    })
    generate.mockImplementationOnce(() => {
      clock += RUN_DEADLINE_MS
      return Promise.resolve({ text: 'Goal: one.' })
    })
    await summarizeConversations(ctx, deps)
    expect(saved.map(s => s.conversationId)).toEqual(['c1'])
    expect(generate).toHaveBeenCalledTimes(1)
  })

  test('skips a path with no answer text', async () => {
    const { ctx, deps, saved, generate } = setup({
      due: due(1),
      paths: { c1: [text('user', 'hi')] },
    })
    const result = await summarizeConversations(ctx, deps)
    expect(generate).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(result.skipped).toBe(1)
  })

  test('does not retry a conversation that failed 3 times for the same newest message, and a new message re-enables it', async () => {
    const answers = Array.from({ length: 10 }, () => new Error('boom'))
    const first = setup({ due: due(1), answers })
    for (let run = 0; run < MAX_FAILURES; run += 1) {
      await expect(
        summarizeConversations(first.ctx, first.deps),
      ).rejects.toBeInstanceOf(FinalJobError)
    }
    expect(first.generate).toHaveBeenCalledTimes(MAX_FAILURES)
    await summarizeConversations(first.ctx, first.deps)
    expect(first.generate).toHaveBeenCalledTimes(MAX_FAILURES)
    first.deps.findDue = () =>
      Promise.resolve([
        {
          conversationId: 'c1',
          userId: 'u1',
          newestAt: '2026-12-09 11:00:00+00',
        },
      ])
    await expect(
      summarizeConversations(first.ctx, first.deps),
    ).rejects.toThrow()
    expect(first.generate).toHaveBeenCalledTimes(MAX_FAILURES + 1)
  })

  test('sends one request for a 500-message path with the transcript capped', async () => {
    const path = Array.from({ length: 250 }, (_, i) =>
      turn(
        `question ${'x'.repeat(400)}${String(i)}`,
        `answer ${'y'.repeat(400)}`,
      ),
    ).flat()
    const { ctx, deps, requests } = setup({ due: due(1), paths: { c1: path } })
    await summarizeConversations(ctx, deps)
    expect(requests).toHaveLength(1)
    expect(String(requests[0]?.prompt).length).toBeLessThan(61_000)
  })

  test('a failing memory step does not fail the run', async () => {
    const afterSummary = vi.fn(() => Promise.reject(new Error('memory down')))
    const { ctx, deps, saved } = setup({ due: due(2), afterSummary })
    const result = await summarizeConversations(ctx, deps)
    expect(result).toMatchObject({ saved: 2, failed: 0 })
    expect(saved).toHaveLength(2)
    const events = (await ctx.closeRun()).events
    expect(events.filter(e => e.step === 'memory')).toHaveLength(2)
  })
})

describe('what the run keeps', () => {
  test('keeps message text out of the run params, events, error and logs', async () => {
    const sentinel = 'SENTINEL-the-quick-brown-fox-jumps-over-lazy-dog'
    const out = capture()
    const logger = createLogger(
      { level: 'debug', nodeEnv: 'test', secrets: {} },
      out.stream,
    )
    const echo = (request: unknown) =>
      new Error(`prompt was ${JSON.stringify(request)}`)
    const { ctx, deps, generate } = setup({
      due: due(2),
      paths: {
        c1: turn(sentinel, 'an answer'),
        c2: turn('another question', sentinel),
      },
      logger,
    })
    generate.mockImplementation(request => Promise.reject(echo(request)))
    await expect(summarizeConversations(ctx, deps)).rejects.toBeInstanceOf(
      FinalJobError,
    )
    const stored = await ctx.closeRun()
    const kept = JSON.stringify(stored) + out.text()
    expect(kept).not.toContain('quick-brown-fox')
    expect(kept).toContain('c1')
  })
})

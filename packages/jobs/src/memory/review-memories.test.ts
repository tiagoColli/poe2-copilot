import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { describe, expect, test, vi } from 'vitest'
import type { JobContext } from '../define.ts'
import { testJobContext } from '../test-context.ts'
import { reviewMemories, type MemoryReviewDeps } from './review-memories.ts'
import type { PathMessage } from './user-text.ts'

const REVIEWER = 'x/reviewer'
const ITEM = {
  conversationId: 'c1',
  userId: 'u1',
  coveredUntil: '2026-12-09 10:00:00.000001+00',
}
const SECRET = 'sentinel-user-words-91c'

const userMessage = (text: string, id = 'm-user'): PathMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
})

type Request = {
  purpose?: string
  scope?: unknown
  model?: string
  prompt?: string
}

function setup(options: {
  answers: (string | Error)[]
  messages?: PathMessage[]
  pending?: (typeof ITEM)[]
  settings?: Partial<JobContext['settings']>
  entries?: { id: string; text: string }[]
  messageIdsAfter?: Set<string>
  previous?: string
  logger?: JobContext['logger']
}) {
  const requests: Request[] = []
  let call = 0
  const generate = vi.fn((request: Request) => {
    requests.push(request)
    const answer = options.answers[call] ?? '{}'
    call += 1
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve({ text: answer })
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
    ...(options.logger && { logger: options.logger }),
    settings: {
      CHAT_SUMMARY_QUIET_MINUTES: 30,
      CHAT_SUMMARY_BATCH: 10,
      CHAT_RETENTION_DAYS: 30,
      CHAT_PURGE_GRACE_DAYS: 14,
      MEMORY_MAX_PROPOSALS: 5,
      MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
      MEMORY_MAX_ENTRIES: 20,
      MODEL_MEMORY_REVIEW: REVIEWER,
      ...options.settings,
    },
  })
  const applied: Parameters<MemoryReviewDeps['apply']>[0][] = []
  const failures: unknown[] = []
  const findToReview = vi.fn(() => Promise.resolve(options.pending ?? [ITEM]))
  const deps: MemoryReviewDeps = {
    findToReview,
    previousCoveredUntil: () => Promise.resolve(options.previous),
    messageIdsAfter: () =>
      Promise.resolve(options.messageIdsAfter ?? new Set()),
    recordFailure: item => {
      failures.push(item)
      return Promise.resolve()
    },
    apply: input => {
      applied.push(input)
      return Promise.resolve({
        changes: input.changes.map(change =>
          change.action === 'add'
            ? { action: 'add' as const, text: change.text }
            : change.action === 'remove'
              ? { action: 'remove' as const, text: 'old' }
              : {
                  action: 'update' as const,
                  text: change.text,
                  previousText: 'old',
                },
        ),
        skippedLimit: 0,
      })
    },
    readPath: () =>
      Promise.resolve({
        messages: options.messages ?? [
          userMessage('I only play melee, never summoner'),
        ],
        problems: 0,
      }),
    listEntries: () =>
      Promise.resolve(
        (options.entries ?? []).map(entry => ({
          ...entry,
          conversationId: null,
          leagueId: null,
          league: null,
          leagueEnded: false,
          createdAt: new Date(),
        })),
      ),
    now: () => new Date('2026-12-09T12:00:00Z'),
  }
  return { ctx, deps, requests, applied, failures, generate, findToReview }
}

const proposals = (items: object[]) => JSON.stringify({ proposals: items })
const decisions = (items: object[]) => JSON.stringify({ decisions: items })

describe('reviewMemories', () => {
  test('saves p1 as proposed and p2 as edited, and no p3', async () => {
    const { ctx, deps, applied } = setup({
      answers: [
        proposals([
          { action: 'add', text: 'plays melee' },
          { action: 'add', text: 'plays sloppy' },
          { action: 'add', text: 'plays solo' },
        ]),
        decisions([
          { ref: 'p1', verdict: 'approve' },
          { ref: 'p2', verdict: 'edit', text: 'never plays summoner' },
          { ref: 'p3', verdict: 'reject' },
        ]),
      ],
    })
    expect(await reviewMemories(ctx, deps)).toEqual({
      reviewed: 1,
      changed: 2,
      failed: 0,
    })
    expect(applied[0]?.changes).toEqual([
      { action: 'add', text: 'plays melee', league: undefined },
      { action: 'add', text: 'never plays summoner', league: undefined },
    ])
  })

  test('a verdict list that misses p3 saves no p3', async () => {
    const { ctx, deps, applied } = setup({
      answers: [
        proposals([
          { action: 'add', text: 'a' },
          { action: 'add', text: 'b' },
          { action: 'add', text: 'c' },
        ]),
        decisions([
          { ref: 'p1', verdict: 'approve' },
          { ref: 'p2', verdict: 'approve' },
        ]),
      ],
    })
    await reviewMemories(ctx, deps)
    expect(
      applied[0]?.changes.map(change => 'text' in change && change.text),
    ).toEqual(['a', 'b'])
  })

  test('maps entry refs to row ids for updates and removals and passes the limit', async () => {
    const { ctx, deps, applied } = setup({
      entries: [
        { id: 'row-1', text: 'plays melee' },
        { id: 'row-2', text: 'plays solo' },
      ],
      answers: [
        proposals([
          { action: 'update', ref: 'm1', text: 'plays ranged' },
          { action: 'remove', ref: 'm2' },
        ]),
        decisions([
          { ref: 'p1', verdict: 'approve' },
          { ref: 'p2', verdict: 'approve' },
        ]),
      ],
    })
    await reviewMemories(ctx, deps)
    expect(applied[0]).toMatchObject({
      limit: 20,
      coveredUntil: ITEM.coveredUntil,
      changes: [
        { action: 'update', id: 'row-1', text: 'plays ranged' },
        { action: 'remove', id: 'row-2' },
      ],
    })
  })

  test('both calls use the purpose memory and the user as scope, the reviewer call carries the reviewer model and the proposer none', async () => {
    const { ctx, deps, requests } = setup({
      answers: [
        proposals([{ action: 'add', text: 'a' }]),
        decisions([{ ref: 'p1', verdict: 'approve' }]),
      ],
    })
    await reviewMemories(ctx, deps)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request).toMatchObject({
        purpose: 'memory',
        scope: { userId: 'u1' },
      })
    }
    expect(requests[0]?.model).toBeUndefined()
    expect(requests[1]?.model).toBe(REVIEWER)
  })

  test('with no proposals there is no reviewer call, and the review is still written', async () => {
    const { ctx, deps, requests, applied } = setup({ answers: [proposals([])] })
    await reviewMemories(ctx, deps)
    expect(requests).toHaveLength(1)
    expect(applied[0]?.changes).toEqual([])
  })

  test('no user text makes no model call and writes the review done', async () => {
    const { ctx, deps, generate, applied } = setup({
      answers: [],
      messages: [
        { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'hi' }] },
      ],
    })
    await reviewMemories(ctx, deps)
    expect(generate).not.toHaveBeenCalled()
    expect(applied).toHaveLength(1)
  })

  test('the proposer reads only text newer than the previous review, with the rest as earlier context', async () => {
    const { ctx, deps, requests } = setup({
      previous: '2026-12-09 09:00:00.000001+00',
      messageIdsAfter: new Set(['new']),
      messages: [
        userMessage('old words', 'old'),
        userMessage('new words', 'new'),
      ],
      answers: [proposals([])],
    })
    await reviewMemories(ctx, deps)
    const prompt = requests[0]?.prompt ?? ''
    expect(prompt.indexOf('new words')).toBeLessThan(
      prompt.indexOf('old words'),
    )
    expect(prompt).toMatch(/NEW[\s\S]*new words[\s\S]*EARLIER[\s\S]*old words/)
  })

  test('with the reviewer setting unset it makes no call and writes one event', async () => {
    const { ctx, deps, generate, findToReview } = setup({
      answers: [],
      settings: { MODEL_MEMORY_REVIEW: undefined },
    })
    expect(await reviewMemories(ctx, deps)).toEqual({
      reviewed: 0,
      changed: 0,
      failed: 0,
    })
    expect(generate).not.toHaveBeenCalled()
    expect(findToReview).not.toHaveBeenCalled()
    const events = (await ctx.closeRun()).events.filter(
      e => e.step === 'memory',
    )
    expect(events).toHaveLength(1)
    expect(events[0]?.message).toContain('MODEL_MEMORY_REVIEW')
  })

  test('a failing call is recorded for retry and the next summary is still handled', async () => {
    const { ctx, deps, failures, applied } = setup({
      pending: [ITEM, { ...ITEM, conversationId: 'c2' }],
      answers: [new Error('boom'), proposals([])],
    })
    expect(await reviewMemories(ctx, deps)).toMatchObject({
      failed: 1,
      reviewed: 1,
    })
    expect(failures).toEqual([ITEM])
    expect(applied).toHaveLength(1)
  })

  test('an answer that is not JSON counts as a failure', async () => {
    const { ctx, deps, failures } = setup({ answers: ['sorry, no'] })
    await reviewMemories(ctx, deps)
    expect(failures).toHaveLength(1)
  })

  test('a missing key stops the step without counting a failure', async () => {
    class Unavailable extends Error {
      override name = 'ModelUnavailableError'
    }
    const { ctx, deps, failures } = setup({
      pending: [ITEM, { ...ITEM, conversationId: 'c2' }],
      answers: [new Unavailable('no key')],
    })
    expect(await reviewMemories(ctx, deps)).toMatchObject({
      failed: 0,
      reviewed: 0,
    })
    expect(failures).toEqual([])
  })

  test('a model error that echoes the prompt leaves no user text in the stored run or the logger lines', async () => {
    const out = capture()
    const logger = createLogger(
      { level: 'debug', nodeEnv: 'test', secrets: {} },
      out.stream,
    )
    const { ctx, deps } = setup({
      logger,
      messages: [userMessage(`my words ${SECRET}`)],
      answers: [new Error(`bad request: my words ${SECRET}`)],
    })
    await reviewMemories(ctx, deps)
    const stored = await ctx.closeRun()
    expect(JSON.stringify(stored)).not.toContain(SECRET)
    expect(
      out
        .lines()
        .map(line => JSON.stringify(line))
        .join(''),
    ).not.toContain(SECRET)
  })

  test('asks for the per-user daily cap and a batch of 10', async () => {
    const { ctx, deps, findToReview } = setup({
      answers: [proposals([])],
      settings: { MEMORY_REVIEWS_PER_USER_PER_DAY: 2 },
    })
    await reviewMemories(ctx, deps)
    expect(findToReview).toHaveBeenCalledWith({
      limit: 10,
      perUserPerDay: 2,
      now: new Date('2026-12-09T12:00:00Z'),
    })
  })
})

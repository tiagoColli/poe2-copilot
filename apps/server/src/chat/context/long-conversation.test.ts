import { chatSettingsSchema, createLogger, parseConfig } from '@poe2/core'
import { summarize } from '@poe2/model'
import type { UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { COMPACT_HARD_TOKENS } from './compaction.ts'
import {
  createCompactionAttempts,
  prepareTurn,
  type Summarizer,
} from './prepare-turn.ts'
import { exchange } from './test-turns.ts'

const settings = parseConfig(chatSettingsSchema, {})
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

type Run = {
  path: UIMessage[]
  prompts: number[]
  compactedAt: number[]
  reasons: (string | undefined)[]
  summaryCalls: number
}

/**
 * Plays `turns` turns through `prepareTurn` against an in-memory store. The
 * fake model reports its prompt size as the characters it was sent over 4,
 * and its answers hold no digits; the summarizer is a second scripted model.
 */
async function play(turns: number, resultChars: number): Promise<Run> {
  const path: UIMessage[] = []
  let stored = {
    summary: null as string | null,
    boundaryId: null as string | null,
    compactedAt: null as number | null,
  }
  const rows: { messageId: string; tokens: number; at: number }[] = []
  let clock = 0
  const run: Run = {
    path,
    prompts: [],
    compactedAt: [],
    reasons: [],
    summaryCalls: 0,
  }
  const scriptedSummary = (): Promise<string> => {
    run.summaryCalls += 1
    return Promise.resolve('Goal: carry on with the armour question.')
  }
  const summarizer: Summarizer = input =>
    summarize({
      kind: 'compaction',
      messages: input.messages,
      previousSummary: input.previousSummary,
      loadedSkills: input.loadedSkills,
      signal: input.signal,
      port: scriptedSummary,
    })
  const attempts = createCompactionAttempts()

  for (let turn = 1; turn <= turns; turn += 1) {
    const [ask, answer] = exchange(turn, { size: resultChars })
    if (ask === undefined || answer === undefined) throw new Error('fixture')
    path.push(ask)
    clock += 1
    const { history, reason } = await prepareTurn({
      conversationId: 'c1',
      path,
      settings,
      data: {
        conversations: {
          getCompaction: () =>
            Promise.resolve({
              summary: stored.summary,
              boundaryId: stored.boundaryId,
              compactedAt:
                stored.compactedAt === null
                  ? null
                  : new Date(stored.compactedAt),
            }),
          saveCompaction: (_id, input) => {
            stored = {
              summary: input.summary,
              boundaryId: input.boundaryMessageId,
              compactedAt: clock,
            }
            return Promise.resolve(true)
          },
        },
        modelCalls: {
          lastChatPromptTokens: (_id, { pathMessageIds, after }) => {
            const row = rows
              .filter(
                r =>
                  pathMessageIds.includes(r.messageId) &&
                  (after === null || r.at > after.getTime()),
              )
              .at(-1)
            return Promise.resolve(row?.tokens)
          },
        },
      },
      summarize: summarizer,
      attempts,
      logger,
      signal: new AbortController().signal,
    })
    const tokens = Math.ceil(JSON.stringify(history).length / 4)
    run.prompts.push(tokens)
    run.reasons.push(reason)
    if (reason !== undefined) run.compactedAt.push(turn)
    clock += 1
    rows.push({ messageId: answer.id, tokens, at: clock })
    path.push(answer)
  }
  return run
}

describe('a long scripted conversation', () => {
  test('keeps every prompt under the limit over 60 turns of 6,000-token results and compacts on tokens', async () => {
    const run = await play(60, 24_000)
    const turnTokens = 6000
    expect(Math.max(...run.prompts)).toBeLessThan(COMPACT_HARD_TOKENS)
    expect(Math.max(...run.prompts)).toBeLessThan(
      settings.CHAT_COMPACT_TOKENS +
        (settings.CHAT_COMPACT_MIN_FOLD + 1) * turnTokens,
    )
    expect(run.reasons).toContain('tokens')
    for (let i = 1; i < run.compactedAt.length; i += 1) {
      const gap = (run.compactedAt[i] ?? 0) - (run.compactedAt[i - 1] ?? 0)
      expect(gap).toBeGreaterThanOrEqual(settings.CHAT_COMPACT_MIN_FOLD)
    }
    for (const turn of run.compactedAt) {
      expect(run.prompts[turn - 1]).toBeLessThan(run.prompts[turn - 2] ?? 0)
    }
    expect(run.summaryCalls).toBe(run.compactedAt.length)
  })

  test('compacts on the turn count with small results, at least twice', async () => {
    const run = await play(60, 200)
    expect(
      run.reasons.filter(r => r === 'turns').length,
    ).toBeGreaterThanOrEqual(2)
    expect(run.reasons).not.toContain('tokens')
  })

  test('the stored conversation is whole after compaction', async () => {
    const run = await play(60, 24_000)
    expect(run.compactedAt.length).toBeGreaterThan(0)
    expect(run.path).toHaveLength(120)
    const first = run.path[1]?.parts[0]
    expect(first).toMatchObject({
      type: 'tool-kb_search',
      output: { body: 'b'.repeat(24_000) },
    })
    expect(JSON.stringify(run.path)).not.toContain('"stub":true')
  })
})

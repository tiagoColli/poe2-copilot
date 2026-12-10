import { describe, expect, test } from 'vitest'
import {
  COMPACT_HARD_TOKENS,
  planCompaction,
  shouldCompact,
  type CompactionSettings,
} from './compaction.ts'

const settings: CompactionSettings = {
  tokens: 40_000,
  turns: 20,
  keepTurns: 6,
  minFold: 3,
}

type M = { id: string; role: 'user' | 'assistant' }

/** `completed` turns of a user message and an answer with `extra` more assistant messages, and a new user message last. */
function path(completed: number, { withNew = true, extra = 0 } = {}): M[] {
  const out: M[] = []
  for (let n = 1; n <= completed; n += 1) {
    out.push({ id: `u${String(n)}`, role: 'user' })
    out.push({ id: `a${String(n)}`, role: 'assistant' })
    for (let k = 0; k < extra; k += 1) {
      out.push({ id: `a${String(n)}-${String(k)}`, role: 'assistant' })
    }
  }
  if (withNew) out.push({ id: `u${String(completed + 1)}`, role: 'user' })
  return out
}

describe('shouldCompact', () => {
  test('compacts past 40000 prompt tokens or 20 turns', () => {
    const ask = (promptTokens: number | undefined, userTurns: number) =>
      shouldCompact({ promptTokens, userTurns }, settings)
    expect(ask(40_000, 10)).toBeUndefined()
    expect(ask(40_001, 10)).toBe('tokens')
    expect(ask(10_000, 20)).toBeUndefined()
    expect(ask(10_000, 21)).toBe('turns')
    expect(ask(undefined, 21)).toBe('turns')
    expect(ask(undefined, 5)).toBeUndefined()
  })

  test('names tokens first when both limits are passed', () => {
    expect(
      shouldCompact({ promptTokens: 50_000, userTurns: 30 }, settings),
    ).toBe('tokens')
  })
})

describe('planCompaction', () => {
  const plan = (
    messages: M[],
    options: { boundaryId?: string; promptTokens?: number } = {},
  ) => planCompaction({ path: messages, settings, ...options })

  test('does not fold with 5 or exactly 6 completed turns', () => {
    expect(plan(path(5))).toBeUndefined()
    expect(plan(path(6))).toBeUndefined()
  })

  test('does not fold when fewer than 3 turns would move', () => {
    expect(plan(path(7))).toBeUndefined()
    expect(plan(path(8))).toBeUndefined()
  })

  test('folds everything but the last 6 turns and ends at a turn end', () => {
    const result = plan(path(9))
    expect(result?.boundaryId).toBe('a3')
    expect(result?.messages.map(m => m.id)).toEqual([
      'u1',
      'a1',
      'u2',
      'a2',
      'u3',
      'a3',
    ])
  })

  test('folds from the stored boundary', () => {
    const result = plan(path(12), { boundaryId: 'a3' })
    expect(result?.boundaryId).toBe('a6')
    expect(result?.messages.map(m => m.id)).toEqual([
      'u4',
      'a4',
      'u5',
      'a5',
      'u6',
      'a6',
    ])
  })

  test('puts the boundary after the last message of a turn with several answers', () => {
    const result = plan(path(9, { extra: 3 }))
    expect(result?.boundaryId).toBe('a3-2')
  })

  test('never folds or counts the new user message', () => {
    const result = plan(path(9))
    expect(result?.messages.map(m => m.id)).not.toContain('u10')
    expect(plan(path(8, { withNew: true }))).toBeUndefined()
  })

  test('counts a conversation that ends in an answer as completed', () => {
    expect(plan(path(9, { withNew: false }))?.boundaryId).toBe('a3')
  })

  test('depends on the turn count only, not on tied sizes', () => {
    expect(plan(path(9), { promptTokens: 50_000 })?.boundaryId).toBe('a3')
    expect(plan(path(9), { promptTokens: 50_001 })?.boundaryId).toBe('a3')
  })

  test('over 100000 tokens one turn is enough', () => {
    expect(plan(path(7), { promptTokens: COMPACT_HARD_TOKENS })).toBeUndefined()
    expect(
      plan(path(7), { promptTokens: COMPACT_HARD_TOKENS + 1 })?.boundaryId,
    ).toBe('a1')
  })

  test('with big turns compacts at most once per 3 turns', () => {
    let boundaryId: string | undefined
    const folds: number[] = []
    for (let completed = 6; completed <= 20; completed += 1) {
      const result = plan(path(completed), {
        promptTokens: 45_000,
        ...(boundaryId !== undefined && { boundaryId }),
      })
      if (result !== undefined) {
        boundaryId = result.boundaryId
        folds.push(completed)
      }
    }
    expect(folds).toEqual([9, 12, 15, 18])
  })

  test('folds from the start when the stored boundary is not on the path', () => {
    expect(plan(path(9), { boundaryId: 'gone' })?.boundaryId).toBe('a3')
  })
})

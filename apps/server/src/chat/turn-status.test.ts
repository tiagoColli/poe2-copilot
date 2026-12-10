import type { UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { finalStatus, normalizeParts } from './turn-status.ts'

type Part = UIMessage['parts'][number]

const tool = (state: string): Part =>
  ({
    type: 'tool-league_state',
    toolCallId: 'c1',
    state,
    input: {},
  }) as unknown as Part

describe('finalStatus', () => {
  test.each([
    ['stopped', 'user', 'stopped'],
    ['stopped', 'shutdown', 'interrupted'],
    ['stopped', undefined, 'stopped'],
    ['stopped', 'user_deleted', 'interrupted'],
    ['complete', 'shutdown', 'complete'],
    ['interrupted', undefined, 'interrupted'],
    ['error', 'user', 'error'],
  ] as const)('%s with stop reason %s is stored %s', (status, reason, want) => {
    expect(finalStatus({ status }, reason)).toBe(want)
  })
})

describe('normalizeParts', () => {
  test('drops a tool part with no result and keeps one with an error', () => {
    const kept = normalizeParts([
      tool('input-streaming'),
      tool('input-available'),
      tool('input-error'),
      tool('output-error'),
      tool('output-available'),
    ])
    expect(kept.map(part => (part as { state?: string }).state)).toEqual([
      'output-error',
      'output-available',
    ])
  })

  test('keeps a streaming text as done', () => {
    expect(
      normalizeParts([{ type: 'text', text: 'so far', state: 'streaming' }]),
    ).toEqual([{ type: 'text', text: 'so far', state: 'done' }])
  })

  test('a message left with only step markers keeps no parts', () => {
    expect(
      normalizeParts([{ type: 'step-start' }, tool('input-available')]),
    ).toEqual([])
  })

  test('keeps the parts of a finished answer in order', () => {
    const parts: Part[] = [
      { type: 'step-start' },
      tool('output-available'),
      { type: 'step-start' },
      { type: 'text', text: 'done', state: 'done' },
    ]
    expect(normalizeParts(parts)).toEqual(parts)
  })
})

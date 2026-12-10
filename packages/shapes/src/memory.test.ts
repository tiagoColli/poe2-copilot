import { describe, expect, test } from 'vitest'
import { memoryEntrySchema, memorySaveOutput } from './memory.ts'

const entry = {
  id: '0195f8a0-0000-7000-8000-000000000001',
  text: 'prefers melee builds',
  league: null,
  leagueEnded: false,
  createdAt: '2026-12-09T10:00:00.000Z',
}

describe('memory shapes', () => {
  test('memoryEntrySchema accepts the route item and rejects a missing leagueEnded', () => {
    expect(memoryEntrySchema.safeParse(entry).success).toBe(true)
    expect(
      memoryEntrySchema.safeParse({ ...entry, league: 'Dawn' }).success,
    ).toBe(true)
    expect(
      memoryEntrySchema.safeParse({ ...entry, leagueEnded: undefined }).success,
    ).toBe(false)
  })

  test('memorySaveOutput accepts the tool output and rejects a missing text', () => {
    const output = {
      id: entry.id,
      text: entry.text,
      league: null,
      alreadySaved: false,
    }
    expect(memorySaveOutput.safeParse(output).success).toBe(true)
    expect(
      memorySaveOutput.safeParse({ ...output, text: undefined }).success,
    ).toBe(false)
  })
})

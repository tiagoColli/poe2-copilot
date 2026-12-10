import { describe, expect, test } from 'vitest'
import { NEW_CHAT_IDLE_MS, NEW_CHAT_USER_TURNS } from './chat-settings'
import { shouldSuggestNewChat } from './new-chat-suggestion'

const now = Date.parse('2026-12-10T12:00:00.000Z')
const at = (idleMs: number) => new Date(now - idleMs).toISOString()

describe('shouldSuggestNewChat', () => {
  test('does not suggest below both thresholds', () => {
    expect(
      shouldSuggestNewChat({
        updatedAt: at(NEW_CHAT_IDLE_MS - 1),
        userTurns: NEW_CHAT_USER_TURNS - 1,
        now,
      }),
    ).toBe(false)
  })

  test('suggests a new chat when idle too long, exactly at the threshold', () => {
    expect(
      shouldSuggestNewChat({
        updatedAt: at(NEW_CHAT_IDLE_MS),
        userTurns: 1,
        now,
      }),
    ).toBe(true)
  })

  test('suggests a new chat when the chat grows long, exactly at the threshold', () => {
    expect(
      shouldSuggestNewChat({
        updatedAt: at(0),
        userTurns: NEW_CHAT_USER_TURNS,
        now,
      }),
    ).toBe(true)
  })
})

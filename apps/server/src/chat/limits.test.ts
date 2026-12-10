import { ConfigError, loadConfig } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { chatLimits } from './limits.ts'

const base = { HTTP_CONTACT: 'dev@example.com' }

describe('chatLimits', () => {
  test('chatLimits maps every key', () => {
    expect(chatLimits(loadConfig(base))).toEqual({
      toolRounds: 8,
      modelCalls: 10,
      toolConcurrency: 4,
      toolTimeoutMs: { short: 10000, long: 20000 },
      modelCallTimeoutMs: 60000,
      turnTimeoutMs: 120000,
      toolAttempts: 2,
      toolFailures: 3,
    })
  })

  test('chatLimits refuses a call limit that leaves no room for the final answer', () => {
    for (const calls of ['8', '5']) {
      const config = loadConfig({
        ...base,
        CHAT_TOOL_ROUNDS: '8',
        CHAT_MODEL_CALLS: calls,
      })
      expect(() => chatLimits(config)).toThrow(ConfigError)
    }
    const fine = loadConfig({
      ...base,
      CHAT_TOOL_ROUNDS: '8',
      CHAT_MODEL_CALLS: '9',
    })
    expect(chatLimits(fine).modelCalls).toBe(9)
  })
})

import { createLogger } from '@poe2/core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createShutdown, recoverInterruptedTurns } from './lifecycle.ts'
import { createTurnRegistry } from './turn-registry.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function claim(registry: ReturnType<typeof createTurnRegistry>, id: string) {
  const result = registry.claim(id)
  if (!result.ok) throw new Error('claim')
  const turn = result.turn
  turn.signal.addEventListener('abort', () => {
    turn.release()
  })
  return turn
}

describe('recoverInterruptedTurns', () => {
  test('asks the system module to interrupt streaming messages', async () => {
    const interrupt = vi.fn(() =>
      Promise.resolve({ messages: 2, toolCalls: 1 }),
    )
    await recoverInterruptedTurns(
      { interruptStreamingMessages: interrupt },
      logger,
    )
    expect(interrupt).toHaveBeenCalledTimes(1)
  })
})

describe('shutdown', () => {
  test('with no turn returns at once and refuses new turns', async () => {
    const registry = createTurnRegistry()
    await createShutdown({ registry, logger })(60_000)
    expect(registry.claim('a')).toEqual({ ok: false, reason: 'shutting_down' })
  })

  test('a turn that ends inside the limit is left alone', async () => {
    const registry = createTurnRegistry()
    const turn = claim(registry, 'a')
    const done = createShutdown({ registry, logger })(1000)
    await vi.advanceTimersByTimeAsync(300)
    turn.release()
    await done
    expect(turn.signal.aborted).toBe(false)
    expect(turn.stopReason()).toBeUndefined()
  })

  test('a turn past the limit is stopped for shutdown', async () => {
    const registry = createTurnRegistry()
    const turn = claim(registry, 'a')
    const done = createShutdown({ registry, logger })(1000)
    await vi.advanceTimersByTimeAsync(1000)
    await done
    expect(turn.signal.aborted).toBe(true)
    expect(turn.stopReason()).toBe('shutdown')
  })

  test('a second call returns the same promise', () => {
    const registry = createTurnRegistry()
    const shutdown = createShutdown({ registry, logger })
    expect(shutdown(1000)).toBe(shutdown(1000))
  })

  test('a stop still works during shutdown', async () => {
    const registry = createTurnRegistry()
    const turn = claim(registry, 'a')
    void createShutdown({ registry, logger })(60_000)
    expect(await registry.stop('a', 'user')).toBe(true)
    expect(turn.stopReason()).toBe('user')
  })
})

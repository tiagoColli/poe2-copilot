import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createTurnRegistry, type ClaimedTurn } from './turn-registry.ts'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function claimed(registry: ReturnType<typeof createTurnRegistry>, id: string) {
  const result = registry.claim(id)
  if (!result.ok) throw new Error(`could not claim ${id}`)
  return result.turn
}

describe('claim', () => {
  test('succeeds once per conversation and fails while held', () => {
    const registry = createTurnRegistry()
    expect(registry.claim('a').ok).toBe(true)
    expect(registry.claim('a')).toEqual({ ok: false, reason: 'busy' })
  })

  test('two conversations run together', () => {
    const registry = createTurnRegistry()
    expect(registry.claim('a').ok).toBe(true)
    expect(registry.claim('b').ok).toBe(true)
  })

  test('release frees the slot', () => {
    const registry = createTurnRegistry()
    claimed(registry, 'a').release()
    expect(registry.claim('a').ok).toBe(true)
  })

  test('isRunning is true while claimed and false after release', () => {
    const registry = createTurnRegistry()
    const turn = claimed(registry, 'a')
    expect(registry.isRunning('a')).toBe(true)
    turn.release()
    expect(registry.isRunning('a')).toBe(false)
  })

  test('after beginShutdown a claim is refused', () => {
    const registry = createTurnRegistry()
    registry.beginShutdown()
    expect(registry.claim('a')).toEqual({ ok: false, reason: 'shutting_down' })
  })

  test('a stale release does not free a newer claim', () => {
    const registry = createTurnRegistry()
    const first = claimed(registry, 'a')
    first.release()
    claimed(registry, 'a')
    first.release()
    expect(registry.isRunning('a')).toBe(true)
  })
})

describe('stop', () => {
  test('nothing running gives false', async () => {
    expect(await createTurnRegistry().stop('a', 'user')).toBe(false)
  })

  test('aborts the signal with the reason and resolves after the final save', async () => {
    const registry = createTurnRegistry()
    const turn = claimed(registry, 'a')
    let resolved = false
    const stopping = registry.stop('a', 'shutdown').then(value => {
      resolved = true
      return value
    })
    expect(turn.signal.aborted).toBe(true)
    expect(turn.stopReason()).toBe('shutdown')
    await vi.advanceTimersByTimeAsync(100)
    expect(resolved).toBe(false)
    turn.release()
    expect(await stopping).toBe(true)
  })

  test('a second stop is false and aborts once', async () => {
    const registry = createTurnRegistry()
    const turn = claimed(registry, 'a')
    const abort = vi.fn()
    turn.signal.addEventListener('abort', abort)
    const first = registry.stop('a', 'user')
    const second = registry.stop('a', 'shutdown')
    turn.release()
    expect([await first, await second]).toEqual([true, false])
    expect(abort).toHaveBeenCalledTimes(1)
    expect(turn.stopReason()).toBe('user')
  })

  test('resolves at the bound when the final save takes longer', async () => {
    const registry = createTurnRegistry({ stopWaitMs: 5000 })
    claimed(registry, 'a')
    let resolved = false
    void registry.stop('a', 'user').then(() => {
      resolved = true
    })
    await vi.advanceTimersByTimeAsync(4999)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(resolved).toBe(true)
  })

  test('isTurnOf names the answer the turn is writing', () => {
    const registry = createTurnRegistry()
    claimed(registry, 'a').setMessageId('m1')
    expect(registry.isTurnOf('a', 'm1')).toBe(true)
    expect(registry.isTurnOf('a', 'm2')).toBe(false)
    expect(registry.isTurnOf('b', 'm1')).toBe(false)
  })
})

describe('drain', () => {
  test('with no turn resolves at once', async () => {
    expect(await createTurnRegistry().drain(1000)).toEqual([])
  })

  test('returns the ids still running at the limit: one of three ends in time', async () => {
    const registry = createTurnRegistry()
    const turns: Record<string, ClaimedTurn> = {
      a: claimed(registry, 'a'),
      b: claimed(registry, 'b'),
      c: claimed(registry, 'c'),
    }
    const drained = registry.drain(1000)
    await vi.advanceTimersByTimeAsync(200)
    turns.a?.release()
    await vi.advanceTimersByTimeAsync(800)
    expect((await drained).sort()).toEqual(['b', 'c'])
  })

  test('resolves before the limit when every turn ends', async () => {
    const registry = createTurnRegistry()
    const turn = claimed(registry, 'a')
    const drained = registry.drain(60_000)
    turn.release()
    expect(await drained).toEqual([])
  })
})

describe('one user across conversations', () => {
  test('a user holds at most maxTurnsPerUser turns, and another user is not counted', () => {
    const registry = createTurnRegistry({ maxTurnsPerUser: 2 })
    expect(registry.claim('a', 'u1').ok).toBe(true)
    expect(registry.claim('b', 'u1').ok).toBe(true)
    expect(registry.claim('c', 'u1')).toEqual({
      ok: false,
      reason: 'too_many_turns',
    })
    expect(registry.claim('d', 'u2').ok).toBe(true)
  })

  test('a release lets the user start another turn', () => {
    const registry = createTurnRegistry({ maxTurnsPerUser: 1 })
    const first = registry.claim('a', 'u1')
    if (!first.ok) throw new Error('claim')
    expect(registry.claim('b', 'u1').ok).toBe(false)
    first.turn.release()
    expect(registry.claim('b', 'u1').ok).toBe(true)
  })

  test('a refused user cannot claim until allowed again', () => {
    const registry = createTurnRegistry()
    registry.refuseUser('u1')
    expect(registry.claim('a', 'u1')).toEqual({
      ok: false,
      reason: 'user_refused',
    })
    registry.allowUser('u1')
    expect(registry.claim('a', 'u1').ok).toBe(true)
  })
})

describe('serialise', () => {
  test('runs a user tasks one after the other, even when one fails', async () => {
    const registry = createTurnRegistry()
    const log: string[] = []
    const gate = Promise.withResolvers<undefined>()
    const first = registry.serialise('u1', async () => {
      log.push('first start')
      await gate.promise
      log.push('first end')
    })
    const second = registry.serialise('u1', () => {
      log.push('second')
      return Promise.reject(new Error('boom'))
    })
    const third = registry.serialise('u1', () => {
      log.push('third')
      return Promise.resolve(3)
    })
    const other = registry.serialise('u2', () => {
      log.push('other user')
      return Promise.resolve()
    })
    await other
    expect(log).toEqual(['first start', 'other user'])
    gate.resolve(undefined)
    await first
    await expect(second).rejects.toThrow('boom')
    await expect(third).resolves.toBe(3)
    expect(log).toEqual([
      'first start',
      'other user',
      'first end',
      'second',
      'third',
    ])
  })
})

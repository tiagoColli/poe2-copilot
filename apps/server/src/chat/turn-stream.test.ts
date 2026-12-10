import { describe, expect, test } from 'vitest'
import { KEEP_ALIVE_MS } from './turn-stream.ts'

describe('the stream keep-alive', () => {
  test('is sent at least every 15 seconds, the longest silence a proxy idle timeout allows', () => {
    expect(KEEP_ALIVE_MS).toBeGreaterThan(0)
    expect(KEEP_ALIVE_MS).toBeLessThanOrEqual(15_000)
  })
})

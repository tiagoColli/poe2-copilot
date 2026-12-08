import { describe, expect, test } from 'vitest'
import { digestKey } from './run-key.ts'

describe('digestKey', () => {
  test('K0: the same parts give the same 64 hex, other parts another key', () => {
    expect(digestKey(['a', 'b'])).toMatch(/^[0-9a-f]{64}$/)
    expect(digestKey(['a', 'b'])).toBe(digestKey(['a', 'b']))
    expect(digestKey(['a,b'])).not.toBe(digestKey(['a', 'b']))
  })

  test('a long value still gives 64 characters', () => {
    expect(digestKey(['"'.repeat(500)])).toHaveLength(64)
  })
})

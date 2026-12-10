import { describe, expect, test } from 'vitest'
import { assertCanRun } from './guard.ts'

describe('assertCanRun', () => {
  test('refuses to run when CI is set', () => {
    expect(() => {
      assertCanRun({ CI: 'true', OPENROUTER_API_KEY: 'sk-secret' })
    }).toThrow(/CI/)
  })

  test('names the missing key and never a key value', () => {
    expect(() => {
      assertCanRun({})
    }).toThrow(/OPENROUTER_API_KEY/)
    try {
      assertCanRun({ CI: 'true', OPENROUTER_API_KEY: 'sk-secret' })
    } catch (error) {
      expect(String(error)).not.toContain('sk-secret')
    }
  })

  test('passes with no CI and a key', () => {
    expect(() => {
      assertCanRun({ OPENROUTER_API_KEY: 'sk-x' })
    }).not.toThrow()
  })
})

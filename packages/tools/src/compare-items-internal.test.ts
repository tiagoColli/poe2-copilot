import { describe, expect, test, vi } from 'vitest'

vi.mock('@poe2/core', async importOriginal => {
  const original = await importOriginal<typeof import('@poe2/core')>()
  return {
    ...original,
    parseItemText: vi.fn((text: string) => ({
      ok: false,
      error: { code: 'internal', message: text },
    })),
  }
})

const { compareItemTexts } = await import('./compare-items.ts')

describe('compare_items when the parser fails inside', () => {
  test('a parser failure fails with which text could not be read, never the parser message', () => {
    expect(() =>
      compareItemTexts({ first: 'SECRET ONE', second: 'SECRET TWO' }),
    ).toThrow('The first text could not be read')
    try {
      compareItemTexts({ first: 'SECRET ONE', second: 'SECRET TWO' })
    } catch (error) {
      expect((error as Error).message).not.toContain('SECRET')
    }
  })
})

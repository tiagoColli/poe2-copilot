import { listFixtures } from '@poe2/core/item-text-testing'
import { describe, expect, test, vi } from 'vitest'

vi.mock('@poe2/core', async importOriginal => {
  const original = await importOriginal<typeof import('@poe2/core')>()
  return {
    ...original,
    parseItemText: vi.fn((text: string) =>
      text.startsWith('SECRET')
        ? { ok: false, error: { code: 'internal', message: text } }
        : original.parseItemText(text),
    ),
  }
})

const { compareItemTexts } = await import('./compare-items.ts')

const itemText =
  listFixtures().find(
    fixture => fixture.name === '0.5.5/rare-body-armour.advanced',
  )?.text ?? ''

describe('compare_items when the parser fails inside', () => {
  test('a parser failure on the first text names the first, never the parser message', () => {
    expect(() =>
      compareItemTexts({ first: 'SECRET ONE', second: 'SECRET TWO' }),
    ).toThrow(/^The first text could not be read$/)
  })

  test('a parser failure on the second text names the second, never the parser message', () => {
    expect(itemText).not.toBe('')
    expect(() =>
      compareItemTexts({ first: itemText, second: 'SECRET TWO' }),
    ).toThrow(/^The second text could not be read$/)
  })
})

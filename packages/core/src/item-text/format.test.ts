import { describe, expect, test } from 'vitest'
import { detectFormat } from './format.ts'
import type { ItemMod, ModSource, ModValue } from './types.ts'

function mod(source: ModSource, values: ModValue[] = [{ value: 1 }]): ItemMod {
  return {
    source,
    text: 'x',
    template: '#',
    values,
    lines: [],
    reminderText: [],
  }
}

describe('detectFormat', () => {
  test('FMT1–FMT7: format is advanced, plain or either', () => {
    expect(detectFormat(true, [mod('explicit')])).toBe('advanced')
    expect(
      detectFormat(false, [
        mod('explicit', [{ value: 5, range: { from: 1, to: 5 } }]),
      ]),
    ).toBe('advanced')
    expect(detectFormat(false, [])).toBe('either')
    expect(detectFormat(false, [mod('rune'), mod('enchant')])).toBe('either')
    expect(detectFormat(false, [mod('explicit')])).toBe('plain')
    expect(detectFormat(false, [mod('rune'), mod('implicit')])).toBe('plain')
    expect(detectFormat(false, [])).toBe('either')
  })
})

import { describe, expect, test } from 'vitest'
import { magicBaseType } from './magic-name.ts'
import type { ModHeader } from './types.ts'

function header(kind: 'prefix' | 'suffix', name: string): ModHeader {
  return { text: `{ ${name} }`, kind, name, tags: [] }
}

const plainInput = { headers: [], unidentified: false }

describe('magicBaseType', () => {
  test('MN1: advanced removes the header affix names', () => {
    expect(
      magicBaseType('Crackling Temple Maul of the Brute', {
        headers: [
          header('prefix', 'Crackling'),
          header('suffix', 'of the Brute'),
        ],
        unidentified: false,
      }),
    ).toEqual({ resolved: true, name: 'Temple Maul' })
  })

  test('MN2: advanced with a prefix only', () => {
    expect(
      magicBaseType('Sprouting Silver Charm', {
        headers: [header('prefix', 'Sprouting')],
        unidentified: false,
      }),
    ).toEqual({ resolved: true, name: 'Silver Charm' })
  })

  test('MN3: a header name not where it belongs falls back to the plain rule', () => {
    const headers = [header('prefix', 'Crackling')]
    expect(
      magicBaseType('Temple Maul Crackling', { headers, unidentified: false }),
    ).toEqual({ resolved: false })
    expect(
      magicBaseType('Temple Maul Crackling', {
        headers,
        unidentified: false,
        baseTypes: ['Temple Maul'],
      }),
    ).toEqual({ resolved: true, name: 'Temple Maul' })
  })

  test('MN4: plain with a list finds the longest whole-word base', () => {
    expect(
      magicBaseType('Sapphire Ring of the Whale', {
        ...plainInput,
        baseTypes: ['Ring', 'Sapphire Ring'],
      }),
    ).toEqual({ resolved: true, name: 'Sapphire Ring' })
  })

  test('MN5: equal lengths go to list order', () => {
    expect(
      magicBaseType('Ruby Ring Gold Ring Iron Ring', {
        ...plainInput,
        baseTypes: ['Iron Ring', 'Gold Ring', 'Ruby Ring'],
      }),
    ).toEqual({ resolved: true, name: 'Iron Ring' })
  })

  test('MN6: only whole words match', () => {
    expect(
      magicBaseType('Goldring of X', { ...plainInput, baseTypes: ['Gold'] }),
    ).toEqual({ resolved: false })
  })

  test('MN7: plain without a list keeps the whole line and leaves the base unresolved', () => {
    expect(magicBaseType('Sapphire Ring of the Whale', plainInput)).toEqual({
      resolved: false,
    })
  })

  test('MN8: plain with a list and no match is unresolved', () => {
    expect(
      magicBaseType('Sapphire Ring of the Whale', {
        ...plainInput,
        baseTypes: ['Amulet'],
      }),
    ).toEqual({ resolved: false })
  })

  test('MN9: an unidentified magic item resolves to its line', () => {
    expect(
      magicBaseType('Sapphire Ring', { headers: [], unidentified: true }),
    ).toEqual({ resolved: true, name: 'Sapphire Ring' })
  })

  test('MN10: an empty list is unresolved', () => {
    expect(
      magicBaseType('Sapphire Ring', { ...plainInput, baseTypes: [] }),
    ).toEqual({ resolved: false })
  })
})

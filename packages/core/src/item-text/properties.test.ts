import { describe, expect, test } from 'vitest'
import { isPropertySection, readProperty } from './properties.ts'

describe('readProperty and isPropertySection', () => {
  test('PR1: an augmented damage range', () => {
    expect(readProperty('Physical Damage: 74-231 (augmented)')).toEqual({
      text: 'Physical Damage: 74-231 (augmented)',
      name: 'Physical Damage',
      value: '74-231',
      augmented: true,
      parts: [{ min: 74, max: 231 }],
    })
  })

  test('PR2: elemental damage has one tagged part per element', () => {
    const property = readProperty(
      'Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)',
    )
    expect(property.augmented).toBe(false)
    expect(property.parts).toEqual([
      { min: 27, max: 36, tag: 'fire' },
      { min: 9, max: 13, tag: 'cold' },
      { min: 5, max: 82, tag: 'lightning' },
    ])
  })

  test('PR3: a percentage is one part', () => {
    expect(readProperty('Critical Hit Chance: 5.00%').parts).toEqual([
      { min: 5, max: 5 },
    ])
  })

  test('PR4: a charm section keeps a property without a name', () => {
    const lines = [
      'Quality: +14% (augmented)',
      'Lasts 3.40 (augmented) Seconds',
    ]
    expect(isPropertySection(lines, true)).toBe(true)
    expect(readProperty(lines[0] ?? '')).toMatchObject({
      name: 'Quality',
      value: '+14%',
      augmented: true,
      parts: [{ min: 14, max: 14 }],
    })
    const lasts = readProperty(lines[1] ?? '')
    expect(lasts).toEqual({
      text: 'Lasts 3.40 (augmented) Seconds',
      augmented: true,
      parts: [{ min: 3.4, max: 3.4 }],
    })
  })

  test('PR5: an unknown waystone property is a generic property', () => {
    expect(
      readProperty('Waystone Drop Chance: +75% (augmented)'),
    ).toMatchObject({
      name: 'Waystone Drop Chance',
      value: '+75%',
      augmented: true,
    })
  })

  test('PR6: a later section of Name: value lines is a property section', () => {
    expect(isPropertySection(['Foo: 12'], false)).toBe(true)
    expect(readProperty('Foo: 12')).toMatchObject({ name: 'Foo', value: '12' })
  })

  test('PR7: a section with a header or a suffixed line is not a property section', () => {
    expect(isPropertySection(['{ Implicit Modifier }', 'Foo: 12'], true)).toBe(
      false,
    )
    expect(isPropertySection(['Foo: 12', 'Bar: 1 (rune)'], true)).toBe(false)
    expect(
      isPropertySection(['Foo: 12', 'Adds 1 to 2 Fire Damage'], false),
    ).toBe(false)
    expect(isPropertySection([], true)).toBe(false)
  })

  test('PR8: thousands commas are read as one number', () => {
    expect(
      readProperty('Physical Damage: 414-1,043 (augmented)'),
    ).toMatchObject({ augmented: true, parts: [{ min: 414, max: 1043 }] })
  })

  test('PR9: a section before the item level is a property section without any Name: value line', () => {
    const lines = [
      'Lasts 1 Second',
      'Consumes 80 of 80 Charges on use',
      'Currently has 0 Charges',
      '15% increased Rarity of Items found',
    ]
    expect(isPropertySection(lines, true, true)).toBe(true)
    expect(isPropertySection(lines, false, true)).toBe(true)
    expect(isPropertySection(lines, true, false)).toBe(false)
    expect(isPropertySection([...lines, 'Foo (rune)'], true, true)).toBe(false)
    expect(readProperty(lines[1] ?? '')).toEqual({
      text: 'Consumes 80 of 80 Charges on use',
      augmented: false,
      parts: [
        { min: 80, max: 80 },
        { min: 80, max: 80 },
      ],
    })
  })
})

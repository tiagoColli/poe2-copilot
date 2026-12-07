import { describe, expect, test } from 'vitest'
import { readModLine } from './mod-line.ts'

describe('readModLine', () => {
  test('ML1: two ranged values', () => {
    expect(readModLine('Adds 5(1-5) to 82(62-89) Lightning Damage')).toEqual({
      text: 'Adds 5(1-5) to 82(62-89) Lightning Damage',
      template: 'Adds # to # Lightning Damage',
      values: [
        { value: 5, range: { from: 1, to: 5 } },
        { value: 82, range: { from: 62, to: 89 } },
      ],
    })
  })

  test('ML2: a plus sign stays in the template', () => {
    expect(readModLine('+57(41-60) to Accuracy Rating')).toMatchObject({
      template: '+# to Accuracy Rating',
      values: [{ value: 57, range: { from: 41, to: 60 } }],
    })
  })

  test('ML3: a fixed value has no range', () => {
    const line = readModLine('+3 to Level of all Spell Skills')
    expect(line.values).toEqual([{ value: 3 }])
    expect(line.template).toBe('+# to Level of all Spell Skills')
  })

  test('ML4: decimal value and range', () => {
    expect(
      readModLine('Leeches 7.59(7-7.9)% of Physical Damage as Mana'),
    ).toMatchObject({
      template: 'Leeches #% of Physical Damage as Mana',
      values: [{ value: 7.59, range: { from: 7, to: 7.9 } }],
    })
  })

  test('ML5: a reversed range is kept as written', () => {
    expect(readModLine('14(15-10)% reduced Charm Charges used').values).toEqual(
      [{ value: 14, range: { from: 15, to: 10 } }],
    )
  })

  test('ML6: negative value and negative range', () => {
    expect(readModLine('-10(-15--5)% to Fire Resistance')).toMatchObject({
      template: '-#% to Fire Resistance',
      values: [{ value: -10, range: { from: -15, to: -5 } }],
    })
  })

  test('ML7: a rune suffix is kept in text and dropped from the template', () => {
    expect(readModLine('36% increased Physical Damage (rune)')).toEqual({
      text: '36% increased Physical Damage (rune)',
      template: '#% increased Physical Damage',
      values: [{ value: 36 }],
      suffix: 'rune',
    })
  })

  test('ML8: an added rune is a rune', () => {
    expect(readModLine('12% increased Armour (added rune)').suffix).toBe('rune')
  })

  test('ML9: Unscalable Value sets the flag and leaves the template', () => {
    expect(
      readModLine('Area has patches of Shocked Ground — Unscalable Value'),
    ).toEqual({
      text: 'Area has patches of Shocked Ground — Unscalable Value',
      template: 'Area has patches of Shocked Ground',
      values: [],
      unscalable: true,
    })
  })

  test('ML10: a line without numbers', () => {
    expect(readModLine('Loads an additional bolt')).toEqual({
      text: 'Loads an additional bolt',
      template: 'Loads an additional bolt',
      values: [],
    })
  })

  test('ML11: a value at the start of the line', () => {
    expect(readModLine('17 uses remaining')).toMatchObject({
      template: '# uses remaining',
      values: [{ value: 17 }],
    })
  })

  test('ML12: a desecrated suffix with two ranged values', () => {
    expect(
      readModLine('Adds 54(37-55) to 94(63-94) Physical Damage (desecrated)'),
    ).toMatchObject({
      suffix: 'desecrated',
      template: 'Adds # to # Physical Damage',
      values: [
        { value: 54, range: { from: 37, to: 55 } },
        { value: 94, range: { from: 63, to: 94 } },
      ],
    })
  })

  test('ML13: thousands commas in value and range', () => {
    expect(readModLine('+1,250(1,200-1,300) to Armour')).toMatchObject({
      template: '+# to Armour',
      values: [{ value: 1250, range: { from: 1200, to: 1300 } }],
    })
  })

  test('a hyphen between two numbers is not a minus sign', () => {
    expect(readModLine('Adds 1-50 Lightning Damage').values).toEqual([
      { value: 1 },
      { value: 50 },
    ])
  })

  test('the other source suffixes', () => {
    expect(readModLine('+1 to Strength (implicit)').suffix).toBe('implicit')
    expect(readModLine('+1 to Strength (enchant)').suffix).toBe('enchant')
    expect(readModLine('+1 to Strength (fractured)').suffix).toBe('fractured')
    expect(readModLine('+1 to Strength (crafted)').suffix).toBe('crafted')
  })
})

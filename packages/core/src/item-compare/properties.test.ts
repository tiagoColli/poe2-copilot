import { describe, expect, test } from 'vitest'
import type { ItemProperty } from '../item-text/types.ts'
import { itemPropertyValues, pairProperties } from './properties.ts'
import { fixtureItem, withProperties } from './test-items.ts'

const rows = (name: string) => itemPropertyValues(fixtureItem(name))
const row = (name: string, key: string) =>
  rows(name).find(candidate => candidate.key === key)
const pair = (first: string, second: string) =>
  pairProperties(rows(first), rows(second))

const armour = (value: number): ItemProperty => ({
  text: `Armour: ${String(value)}`,
  name: 'Armour',
  augmented: false,
  parts: [{ min: value, max: value }],
})

describe('itemPropertyValues', () => {
  test('a single-element damage line is one row keyed by its tag', () => {
    expect(row('ee2/bow-three-augments.advanced', 'fire')?.value).toEqual({
      min: 47,
      max: 92,
      average: 69.5,
    })
  })

  test('an elemental damage line gives one row per tag, in order', () => {
    const found = rows('ee2/rare-item.advanced')
    expect(found.map(candidate => candidate.key)).toEqual([
      'Physical Damage',
      'fire',
      'cold',
      'lightning',
      'Critical Hit Chance',
      'Attacks per Second',
    ])
    expect(found[1]?.value).toEqual({ min: 27, max: 36, average: 31.5 })
  })

  test('physical damage is a range and attacks per second a number', () => {
    expect(
      row('0.5.5/unique-spear.advanced', 'Physical Damage')?.value,
    ).toEqual({
      min: 26,
      max: 34,
      average: 30,
    })
    expect(
      row('0.5.5/unique-spear.advanced', 'Attacks per Second')?.value,
    ).toBe(1.39)
  })

  test('damage without attacks per second is still a range row', () => {
    expect(
      row('0.5.5/unique-gloves-original-values.advanced', 'Physical Damage')
        ?.value,
    ).toEqual({ min: 242, max: 304, average: 273 })
  })

  test('a property with no parts and no name is keyed by its text with a null value', () => {
    const found = itemPropertyValues(
      withProperties([{ text: 'Odd line', augmented: false, parts: [] }]),
    )
    expect(found).toEqual([
      { key: 'Odd line', name: null, texts: ['Odd line'], value: null },
    ])
  })

  test('an elemental damage line with an untagged part is one null row', () => {
    const found = itemPropertyValues(
      withProperties([
        {
          text: 'Elemental Damage: 1-2 (fire), 3-4',
          name: 'Elemental Damage',
          augmented: false,
          parts: [
            { min: 1, max: 2, tag: 'fire' },
            { min: 3, max: 4 },
          ],
        },
      ]),
    )
    expect(found.map(candidate => [candidate.key, candidate.value])).toEqual([
      ['Elemental Damage', null],
    ])
  })

  test('two rows with one key on one item are summed and list both texts', () => {
    const found = itemPropertyValues(
      withProperties([
        {
          text: 'Fire Damage: 10-20 (fire)',
          name: 'Fire Damage',
          augmented: false,
          parts: [{ min: 10, max: 20, tag: 'fire' }],
        },
        {
          text: 'Elemental Damage: 5-6 (fire)',
          name: 'Elemental Damage',
          augmented: false,
          parts: [{ min: 5, max: 6, tag: 'fire' }],
        },
      ]),
    )
    expect(found).toEqual([
      {
        key: 'fire',
        name: 'Fire Damage',
        texts: ['Fire Damage: 10-20 (fire)', 'Elemental Damage: 5-6 (fire)'],
        value: { min: 15, max: 26, average: 20.5 },
      },
    ])
  })

  test('two number rows with one key are summed; a row with no value makes the sum null', () => {
    expect(
      itemPropertyValues(withProperties([armour(100), armour(23)]))[0]?.value,
    ).toBe(123)
    const partless: ItemProperty = {
      text: 'Armour:',
      name: 'Armour',
      augmented: false,
      parts: [],
    }
    expect(
      itemPropertyValues(withProperties([armour(100), partless]))[0]?.value,
    ).toBeNull()
  })

  test('a damage average is rounded to two decimals', () => {
    const found = itemPropertyValues(
      withProperties([
        {
          text: 'Physical Damage: 0.1-0.2',
          name: 'Physical Damage',
          augmented: false,
          parts: [{ min: 0.1, max: 0.2 }],
        },
      ]),
    )
    expect(found[0]?.value).toEqual({ min: 0.1, max: 0.2, average: 0.15 })
  })

  test('a property with no name is keyed by its text with numbers as #, augmented dropped and a trailing s after a number dropped', () => {
    expect(
      rows('0.5.5/charm-no-quality.advanced').map(candidate => candidate.key),
    ).toEqual([
      'Lasts # Second',
      'Consumes # of # Charge on use',
      'Currently has # Charge',
      '#% increased Rarity of Items found',
    ])
    expect(
      rows('ee2/charm-quality.advanced').map(candidate => candidate.key),
    ).toEqual([
      'Quality',
      'Lasts # Second',
      'Consumes # of # Charge on use',
      'Currently has # Charge',
      'Your speed is unaffected by Slows',
    ])
    const keyOf = (text: string) =>
      itemPropertyValues(
        withProperties([{ text, augmented: false, parts: [] }]),
      )[0]?.key
    expect(keyOf('Lasts 5, 6 Seconds')).toBe('Lasts #, # Second')
    expect(keyOf('Holds 1,043 Charges')).toBe('Holds # Charge')
    expect(keyOf('+12% to something')).toBe('#% to something')
  })

  test('a property number that is not finite is read as 0', () => {
    const huge: ItemProperty = {
      text: 'Lasts 1e999 Seconds',
      augmented: false,
      parts: [{ min: Number.POSITIVE_INFINITY, max: Number.POSITIVE_INFINITY }],
    }
    const damage: ItemProperty = {
      text: 'Physical Damage: 1-1e999',
      name: 'Physical Damage',
      augmented: false,
      parts: [{ min: 1, max: Number.POSITIVE_INFINITY }],
    }
    const fire: ItemProperty = {
      text: 'Fire Damage: 1-1e999 (fire)',
      name: 'Fire Damage',
      augmented: true,
      parts: [{ min: 1, max: Number.POSITIVE_INFINITY, tag: 'fire' }],
    }
    expect(
      itemPropertyValues(withProperties([huge, damage, fire])).map(row => [
        row.key,
        row.value,
      ]),
    ).toEqual([
      ['Lasts #e# Second', 0],
      ['Physical Damage', { min: 1, max: 0, average: 0.5 }],
      ['fire', { min: 1, max: 0, average: 0.5 }],
    ])
  })

  test('the input is not mutated', () => {
    const item = fixtureItem('ee2/rare-item.advanced')
    const copy = structuredClone(item)
    itemPropertyValues(item)
    expect(item).toEqual(copy)
  })
})

describe('pairProperties', () => {
  test('fire damage in one element pairs with the same tag of several', () => {
    const pairs = pair(
      'ee2/bow-three-augments.advanced',
      'ee2/rare-item.advanced',
    )
    const fire = pairs.both.find(candidate => candidate.key === 'fire')
    expect(fire?.difference).toEqual({ min: -20, max: -56, average: -38 })
    expect(pairs.onlySecond.map(candidate => candidate.key)).toEqual([
      'cold',
      'lightning',
    ])
  })

  test('physical damage ranges are paired with a range difference', () => {
    const pairs = pair(
      'ee2/bow-three-augments.advanced',
      'ee2/rare-item.advanced',
    )
    const physical = pairs.both.find(
      candidate => candidate.key === 'Physical Damage',
    )
    expect(physical?.difference).toEqual({
      min: -252,
      max: -473,
      average: -362.5,
    })
  })

  test('attacks per second differ by exactly -0.07', () => {
    const pairs = pair(
      'ee2/bow-three-augments.advanced',
      'ee2/rare-item.advanced',
    )
    expect(
      pairs.both.find(candidate => candidate.key === 'Attacks per Second')
        ?.difference,
    ).toBe(-0.07)
  })

  test('armour on one item is only-first, evasion rating is paired', () => {
    const pairs = pair(
      '0.5.5/rare-body-armour.advanced',
      '0.5.5/rare-body-armour-corruption-enhancement.advanced',
    )
    expect(pairs.onlyFirst.map(candidate => candidate.key)).toContain('Armour')
    expect(
      pairs.both.find(candidate => candidate.key === 'Evasion Rating')
        ?.difference,
    ).toBe(1446)
  })

  test('energy shield differs by 204', () => {
    const pairs = pair(
      '0.5.5/rare-gloves-desecrated-corrupted.advanced',
      '0.5.5/rare-boots-fractured.advanced',
    )
    expect(
      pairs.both.find(candidate => candidate.key === 'Energy Shield')
        ?.difference,
    ).toBe(204)
  })

  test('two charms pair their nameless lines whatever the numbers', () => {
    const pairs = pair(
      '0.5.5/charm-no-quality.advanced',
      'ee2/charm-quality.advanced',
    )
    expect(
      pairs.both.find(candidate => candidate.key === 'Lasts # Second'),
    ).toMatchObject({
      first: { texts: ['Lasts 1 Second'], value: 1 },
      second: { texts: ['Lasts 3.40 (augmented) Seconds'], value: 3.4 },
      difference: 2.4,
    })
    expect(
      pairs.both.find(
        candidate => candidate.key === 'Consumes # of # Charge on use',
      )?.first.texts,
    ).toEqual(['Consumes 80 of 80 Charges on use'])
  })

  test('two null rows with one text pair with a null difference', () => {
    const odd = itemPropertyValues(
      withProperties([{ text: 'Odd line', augmented: false, parts: [] }]),
    )
    const pairs = pairProperties(odd, odd)
    expect(pairs.both.map(candidate => candidate.difference)).toEqual([null])
  })
})

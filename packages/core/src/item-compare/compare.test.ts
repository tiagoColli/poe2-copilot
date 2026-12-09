import { describe, expect, test } from 'vitest'
import { parseItemText } from '../item-text/parse.ts'
import { listFixtures } from '../item-text/test-fixtures.ts'
import { compareItems } from './compare.ts'
import { fixtureItem, unrevealedMod, withMods } from './test-items.ts'

const BODY = '0.5.5/rare-body-armour.advanced'
const BODY_ENHANCED = '0.5.5/rare-body-armour-corruption-enhancement.advanced'
const BOW = 'ee2/bow-three-augments.advanced'
const SPEAR = '0.5.5/unique-spear.advanced'

const compare = (first: string, second: string) =>
  compareItems(fixtureItem(first), fixtureItem(second))

describe('compareItems', () => {
  test('two body armours: shared mods in both with second − first, the rest only on one side', () => {
    const result = compare(BODY, BODY_ENHANCED)
    const evasion = result.mods.both.find(
      pair => pair.key === '# to Evasion Rating',
    )
    expect(evasion?.first.values).toEqual([66])
    expect(evasion?.second.values).toEqual([185])
    expect(evasion?.difference).toEqual([119])
    expect(result.mods.onlyFirst.map(total => total.key)).toContain(
      '#% increased Armour and Evasion',
    )
    const life = result.mods.onlySecond.find(
      total => total.key === '# to maximum Life',
    )
    expect(life?.values).toEqual([74])
    expect(life?.parts).toHaveLength(2)
    expect(result.sameClass).toBe(true)
  })

  test('a bow and a spear are compared on what they share and the result says the classes differ', () => {
    const result = compare(BOW, SPEAR)
    expect(result.sameClass).toBe(false)
    const physical = result.mods.both.find(
      pair => pair.key === '#% increased Physical Damage',
    )
    expect(physical?.first.values).toEqual([189])
    expect(physical?.second.values).toEqual([187])
    expect(physical?.difference).toEqual([-2])
    expect(result.properties.both.map(pair => pair.key)).toEqual(
      expect.arrayContaining([
        'Physical Damage',
        'Critical Hit Chance',
        'Attacks per Second',
      ]),
    )
    expect(result.mods.onlyFirst.map(total => total.key)).toContain(
      '#% increased Attack Speed',
    )
    expect(result.mods.onlySecond.map(total => total.key)).toContain(
      '#% reduced Attack Speed',
    )
    expect(
      result.properties.both.find(pair => pair.key === 'Physical Damage')
        ?.difference,
    ).toEqual({ min: -262, max: -500, average: -381 })
    expect(result.first.totals.dps).toEqual({
      physical: 521.97,
      elemental: 88.27,
    })
    expect(result.second.totals.dps).toEqual({ physical: 41.7, elemental: 0 })
  })

  test('two items of one class say so', () => {
    expect(compare(BODY, BODY).sameClass).toBe(true)
  })

  test('a missing class gives sameClass null', () => {
    const result = compare('ee2/meta-skill-gem.either', SPEAR)
    expect(result.sameClass).toBeNull()
    expect(result.first.itemClass).toBeNull()
    expect(result.first.totals.dps).toBeNull()
    expect(result.second.totals.dps).not.toBeNull()
  })

  test('an item against itself pairs everything with zero differences', () => {
    const result = compare(BODY_ENHANCED, BODY_ENHANCED)
    expect(result.mods.onlyFirst).toEqual([])
    expect(result.mods.onlySecond).toEqual([])
    expect(result.properties.onlyFirst).toEqual([])
    expect(result.properties.onlySecond).toEqual([])
    for (const pair of result.mods.both) {
      expect(pair.difference.every(value => value === 0)).toBe(true)
    }
    for (const pair of result.properties.both) {
      const { difference } = pair
      const zero =
        typeof difference === 'number'
          ? difference === 0
          : difference !== null &&
            difference.min === 0 &&
            difference.max === 0 &&
            difference.average === 0
      expect(zero, pair.key).toBe(true)
    }
    expect(result.sameClass).toBe(true)
    expect(result.first.unrevealed).toEqual({ prefixes: 0, suffixes: 0 })
    expect(result.second.unrevealed).toEqual({ prefixes: 0, suffixes: 0 })
  })

  test('a side carries name, base type, class and rarity; an unresolved base type is null', () => {
    const { first } = compare('0.1/magic-jewel.plain', BODY)
    expect(first.baseType).toBeNull()
    expect(first.name).toBe('Sapphire of Success')
    expect(first.itemClass).toBe('Jewels')
  })

  test('each side carries its own name, resolved base type, class and rarity', () => {
    const result = compare(BODY, SPEAR)
    expect(result.first).toMatchObject({
      name: 'Tempest Shelter',
      baseType: 'Death Mail',
      itemClass: 'Body Armours',
      rarity: 'rare',
    })
    expect(result.second).toMatchObject({
      name: "Tyranny's Grip",
      baseType: 'Ironhead Spear',
      itemClass: 'Spears',
      rarity: 'unique',
    })
  })

  test('unrevealed prefixes and suffixes are reported per side', () => {
    const veiled = withMods([
      unrevealedMod('prefix'),
      unrevealedMod('suffix'),
      unrevealedMod('suffix'),
      unrevealedMod('suffix'),
    ])
    const result = compareItems(veiled, fixtureItem(BODY))
    expect(result.first.unrevealed).toEqual({ prefixes: 1, suffixes: 3 })
    expect(result.second.unrevealed).toEqual({ prefixes: 0, suffixes: 0 })
  })

  test('an unparsed line is counted on its side and changes no mod', () => {
    const fixture = listFixtures().find(
      candidate => candidate.name === '0.5.5/rare-ring-crafted.advanced',
    )
    const text = (fixture?.text ?? '').replace(
      '{ Prefix Modifier "Rotund"',
      'Stray Line Here\n{ Prefix Modifier "Rotund"',
    )
    const parsed = parseItemText(text)
    if (!parsed.ok) throw new Error('did not parse')
    const result = compareItems(parsed.item, parsed.item)
    expect(parsed.item.unparsedLines).toHaveLength(1)
    expect(result.first.unparsedLineCount).toBe(1)
    expect(result.mods.both).toHaveLength(5)
  })

  test('the same inputs twice give equal results', () => {
    expect(compare(BOW, SPEAR)).toEqual(compare(BOW, SPEAR))
  })

  test('swapping the items swaps the sides and negates the differences', () => {
    const forward = compare(BODY, BODY_ENHANCED)
    const backward = compare(BODY_ENHANCED, BODY)
    expect(backward.mods.onlyFirst.map(t => t.key).sort()).toEqual(
      forward.mods.onlySecond.map(t => t.key).sort(),
    )
    expect(backward.mods.onlySecond.map(t => t.key).sort()).toEqual(
      forward.mods.onlyFirst.map(t => t.key).sort(),
    )
    for (const pair of forward.mods.both) {
      const other = backward.mods.both.find(
        candidate => candidate.key === pair.key,
      )
      expect(other?.difference).toEqual(pair.difference.map(value => 0 - value))
    }
  })

  test('neither input is mutated', () => {
    const first = fixtureItem(BOW)
    const second = fixtureItem(SPEAR)
    const copies = [structuredClone(first), structuredClone(second)]
    compareItems(first, second)
    expect([first, second]).toEqual(copies)
  })

  test('a veiled jewel against itself reports its unrevealed mods and no paired mods', () => {
    const result = compare(
      '0.5.5/unique-jewel-veiled.advanced',
      '0.5.5/unique-jewel-veiled.advanced',
    )
    expect(result.first.unrevealed).toEqual({ prefixes: 2, suffixes: 2 })
    expect(result.second.unrevealed).toEqual({ prefixes: 2, suffixes: 2 })
    expect(result.mods).toEqual({ both: [], onlyFirst: [], onlySecond: [] })
  })
})

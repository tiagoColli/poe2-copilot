import { describe, expect, test } from 'vitest'
import type { ItemMod, ParsedItem } from '../item-text/types.ts'
import { pairMods, totalMods } from './mods.ts'
import {
  explicitMod,
  fixtureItem,
  unrevealedMod,
  withMods,
} from './test-items.ts'

const find = (item: ParsedItem, key: string) =>
  totalMods(item).totals.find(total => total.key === key)

describe('totalMods', () => {
  test('the same line from two sources is summed and keeps each source part', () => {
    const total = find(
      fixtureItem('0.5.5/rare-body-armour-corruption-enhancement.advanced'),
      '# to maximum Life',
    )
    expect(total?.values).toEqual([74])
    expect(total?.parts.map(part => part.values)).toEqual([[38], [36]])
    expect(total?.parts.map(part => part.source)).toEqual([
      'enchant',
      'explicit',
    ])
    expect(total?.parts[1]?.gameTier).toBe(2)
    expect(total?.parts[0]?.gameTier).toBeNull()
  })

  test('two explicit lines of one stat are one total with two parts', () => {
    const total = find(
      fixtureItem('0.5.5/rare-body-armour-corruption-enhancement.advanced'),
      '#% increased Evasion Rating',
    )
    expect(total?.values).toEqual([138])
    expect(total?.templates).toEqual(['#% increased Evasion Rating'])
    expect(total?.parts.map(part => part.source)).toEqual([
      'explicit',
      'explicit',
    ])
  })

  test('a +# and a -# line of one stat on one item keep both templates in first-seen order', () => {
    const plus = explicitMod(
      '+20% to Fire Resistance',
      '+#% to Fire Resistance',
      [20],
    )
    const minus = explicitMod(
      '-10% to Fire Resistance',
      '-#% to Fire Resistance',
      [-10],
    )
    expect(
      find(withMods([plus, minus]), '#% to Fire Resistance'),
    ).toMatchObject({
      templates: ['+#% to Fire Resistance', '-#% to Fire Resistance'],
      values: [10],
    })
    expect(
      find(withMods([minus, plus]), '#% to Fire Resistance')?.templates,
    ).toEqual(['-#% to Fire Resistance', '+#% to Fire Resistance'])
  })

  test('decimal values are summed to two decimals', () => {
    const item = withMods([
      explicitMod('0.1% of Damage Leeched', '#% of Damage Leeched', [0.1]),
      explicitMod('0.2% of Damage Leeched', '#% of Damage Leeched', [0.2]),
    ])
    expect(find(item, '#% of Damage Leeched')?.values).toEqual([0.3])
  })

  test('a value that is not finite is read as 0', () => {
    const item = withMods([
      explicitMod('+1e999 to maximum Life', '+# to maximum Life', [
        Number.POSITIVE_INFINITY,
      ]),
    ])
    const total = find(item, '# to maximum Life')
    expect(total?.values).toEqual([0])
    expect(total?.parts[0]?.values).toEqual([0])
  })

  test('an implicit and an explicit line of one stat are one total', () => {
    const total = find(
      fixtureItem('0.5.5/rare-ring-crafted.advanced'),
      '#% to Fire Resistance',
    )
    expect(total?.values).toEqual([57])
    expect(total?.parts.map(part => part.source)).toEqual([
      'implicit',
      'explicit',
    ])
  })

  test('a rune line and an explicit line with one template are one total', () => {
    const total = find(
      fixtureItem('0.5.5/unique-mace.plain'),
      '#% increased Physical Damage',
    )
    expect(total?.values).toEqual([160])
    expect(total?.parts.map(part => part.values[0])).toEqual([60, 100])
    expect(total?.parts.map(part => part.gameTier)).toEqual([null, null])
  })

  test('a -# line and a +# line of one stat share a total key', () => {
    const total = find(
      fixtureItem('synthetic/negative-lines-ring.advanced'),
      '#% to Cold Resistance',
    )
    expect(total?.values).toEqual([-10])
    expect(total?.templates).toEqual(['-#% to Cold Resistance'])
  })

  test('a line with no values has empty values', () => {
    const item = fixtureItem('0.5.5/unique-spear.advanced')
    const total = find(item, 'Knocks Back Enemies on Hit')
    expect(total?.values).toEqual([])
  })

  test('unrevealed prefixes and suffixes are counted apart', () => {
    const item = withMods([
      unrevealedMod('prefix'),
      unrevealedMod('suffix'),
      unrevealedMod('suffix'),
      unrevealedMod('suffix'),
    ])
    expect(totalMods(item)).toEqual({
      totals: [],
      unrevealed: { prefixes: 1, suffixes: 3 },
    })
  })

  test('unrevealed mods are counted by type and not grouped', () => {
    const { totals, unrevealed } = totalMods(
      fixtureItem('0.5.5/unique-jewel-veiled.advanced'),
    )
    expect(unrevealed).toEqual({ prefixes: 2, suffixes: 2 })
    expect(totals).toEqual([])
  })

  test('an unrevealed mod with no type is counted nowhere', () => {
    const base = fixtureItem('0.5.5/rare-ring-crafted.advanced')
    const mod: ItemMod = {
      source: 'explicit',
      unrevealed: true,
      text: '',
      template: '',
      values: [],
      lines: [],
      reminderText: [],
    }
    const item: ParsedItem = { ...base, mods: [mod] }
    expect(totalMods(item)).toEqual({
      totals: [],
      unrevealed: { prefixes: 0, suffixes: 0 },
    })
  })

  test('the value of a line is the current one, not the original', () => {
    const item = fixtureItem('0.5.5/unique-gloves-original-values.advanced')
    const total = totalMods(item).totals.find(candidate =>
      candidate.key.startsWith('Has # to # Physical damage'),
    )
    expect(total?.parts[0]?.values).toEqual([10, 14, 4, 5])
  })

  test('a line with a range and an original value uses its current value', () => {
    const total = find(
      fixtureItem('0.5.5/rare-boots-fractured.advanced'),
      '#% reduced Slowing Potency of Debuffs on You',
    )
    expect(total?.parts[0]?.text).toBe(
      '24(25-21)% reduced Slowing Potency of Debuffs on You',
    )
    expect(total?.values).toEqual([24])
  })

  test('desecrated parts keep their tiers', () => {
    const total = find(
      fixtureItem('0.5.5/rare-gloves-desecrated-corrupted.advanced'),
      '#% increased Energy Shield',
    )
    expect(total?.values).toEqual([87])
    expect(total?.parts.map(part => part.gameTier)).toEqual([1, 5])
    expect(total?.parts.map(part => part.source)).toContain('desecrated')
  })

  test('an item with no mods has no totals', () => {
    expect(
      totalMods(fixtureItem('0.5.5/currency-stack.either')).totals,
    ).toEqual([])
  })

  test('the input is not mutated', () => {
    const item = fixtureItem('0.5.5/rare-ring-crafted.advanced')
    const copy = structuredClone(item)
    totalMods(item)
    expect(item).toEqual(copy)
  })
})

describe('pairMods', () => {
  const totals = (name: string) => totalMods(fixtureItem(name)).totals

  test('shared keys are paired with second − first', () => {
    const pairs = pairMods(
      totals('0.5.5/rare-boots-fractured.advanced'),
      totals('synthetic/negative-lines-ring.advanced'),
    )
    const cold = pairs.both.find(pair => pair.key === '#% to Cold Resistance')
    expect(cold?.first.values).toEqual([41])
    expect(cold?.second.values).toEqual([-10])
    expect(cold?.first.templates).toEqual(['+#% to Cold Resistance'])
    expect(cold?.second.templates).toEqual(['-#% to Cold Resistance'])
    expect(cold?.difference).toEqual([-51])
  })

  test('a decimal difference is rounded to two decimals', () => {
    const leech = (value: number) =>
      totalMods(
        withMods([
          explicitMod(
            `${String(value)}% of Damage Leeched`,
            '#% of Damage Leeched',
            [value],
          ),
        ]),
      ).totals
    expect(pairMods(leech(0.3), leech(1.2)).both[0]?.difference).toEqual([0.9])
  })

  test('a mod with no values pairs with an empty difference', () => {
    const spear = totals('0.5.5/unique-spear.advanced')
    const pairs = pairMods(spear, spear)
    const knock = pairs.both.find(
      pair => pair.key === 'Knocks Back Enemies on Hit',
    )
    expect(knock?.difference).toEqual([])
  })

  test('an item against itself pairs everything in first-occurrence order with zero differences', () => {
    const own = totals('0.5.5/rare-body-armour-corruption-enhancement.advanced')
    const pairs = pairMods(own, own)
    expect(pairs.both.map(pair => pair.key)).toEqual(
      own.map(total => total.key),
    )
    expect(pairs.onlyFirst).toEqual([])
    expect(pairs.onlySecond).toEqual([])
    for (const pair of pairs.both) {
      expect(pair.difference.every(value => value === 0)).toBe(true)
    }
  })

  test('both follows the order of the first item, the rest follow their own side', () => {
    const pairs = pairMods(
      totals('0.5.5/rare-ring-crafted.advanced'),
      totals('synthetic/negative-lines-ring.advanced'),
    )
    expect(pairs.both.map(pair => pair.key)).toEqual([
      '#% to Fire Resistance',
      '# to maximum Life',
      '#% to Lightning Resistance',
    ])
    expect(pairs.onlyFirst.map(total => total.key)).toEqual([
      '# to Evasion Rating',
      '# to Intelligence',
    ])
    expect(pairs.onlySecond.map(total => total.key)).toEqual([
      '#% to Cold Resistance',
      '#% to Chaos Resistance',
    ])
  })

  test('an item with no mods puts everything of the other in its side', () => {
    const rare = totals('0.5.5/rare-ring-crafted.advanced')
    const pairs = pairMods(totals('0.5.5/currency-stack.either'), rare)
    expect(pairs.both).toEqual([])
    expect(pairs.onlyFirst).toEqual([])
    expect(pairs.onlySecond).toEqual(rare)
  })

  test('a range and an original value do not change the part value', () => {
    const item = fixtureItem('0.5.5/rare-ring-crafted.advanced')
    const total = find(item, '# to maximum Life')
    expect(total?.values).toEqual([89])
  })
})

import { describe, expect, test } from 'vitest'
import { itemTotals } from './totals.ts'
import {
  explicitMod,
  fixtureItem,
  withMods,
  withProperties,
} from './test-items.ts'

const totals = (name: string) => itemTotals(fixtureItem(name))

describe('itemTotals', () => {
  test('weapon DPS: physical and elemental from damage properties × attacks per second', () => {
    expect(totals('ee2/bow-three-augments.advanced').dps).toEqual({
      physical: 521.97,
      elemental: 88.27,
    })
    expect(totals('0.5.5/unique-mace.plain').dps).toEqual({
      physical: 727,
      elemental: 276.5,
    })
    expect(totals('ee2/rare-item.advanced').dps).toEqual({
      physical: 58.2,
      elemental: 103.2,
    })
    expect(totals('0.5.5/unique-spear.advanced').dps).toEqual({
      physical: 41.7,
      elemental: 0,
    })
  })

  test('a weapon with only elemental damage has physical DPS 0', () => {
    const item = withProperties([
      {
        text: 'Fire Damage: 10-20 (fire)',
        name: 'Fire Damage',
        augmented: false,
        parts: [{ min: 10, max: 20, tag: 'fire' }],
      },
      {
        text: 'Attacks per Second: 1.50',
        name: 'Attacks per Second',
        augmented: false,
        parts: [{ min: 1.5, max: 1.5 }],
      },
    ])
    expect(itemTotals(item).dps).toEqual({ physical: 0, elemental: 22.5 })
  })

  test('damage without attacks per second has no DPS', () => {
    expect(
      totals('0.5.5/unique-gloves-original-values.advanced').dps,
    ).toBeNull()
  })

  test('resistance totals: elemental lines summed, all-elemental ×3, a two-element line split, chaos apart', () => {
    expect(totals('0.5.5/rare-ring-crafted.advanced').resistance).toEqual({
      elemental: 81,
      chaos: 0,
    })
    expect(
      totals('0.5.5/rare-boots-fractured.advanced').resistance.elemental,
    ).toBe(85)
    expect(totals('ee2/rare-with-implicit.advanced').resistance.elemental).toBe(
      39,
    )
    expect(
      totals('ee2/new-explicit-type-definitions.advanced').resistance,
    ).toEqual({ elemental: 54, chaos: 17 })
    expect(totals('synthetic/negative-lines-ring.advanced').resistance).toEqual(
      {
        elemental: 34,
        chaos: 12,
      },
    )
  })

  test('a line of two resistances counts each one: two elements twice toward elemental, chaos apart', () => {
    const item = withMods([
      explicitMod(
        '+10% to Cold and Lightning Resistances',
        '+#% to Cold and Lightning Resistances',
        [10],
      ),
      explicitMod(
        '+7% to Chaos and Fire Resistances',
        '+#% to Chaos and Fire Resistances',
        [7],
      ),
    ])
    expect(itemTotals(item).resistance).toEqual({ elemental: 27, chaos: 7 })
  })

  test('a rune line of all elemental resistances counts ×3 like any other source', () => {
    expect(totals('0.5.5/unique-shield-runes.plain').resistance.elemental).toBe(
      51,
    )
  })

  test('a maximum resistance line and a minion line are not counted', () => {
    expect(totals('ee2/unique-item.advanced').resistance.elemental).toBe(26)
    expect(totals('ee2/spectre-inc-spirit.advanced').life).toBe(0)
  })

  test('life, mana and energy shield are summed from flat mod lines; energy shield from mods and from the property stay apart', () => {
    expect(
      totals('0.5.5/rare-body-armour-corruption-enhancement.advanced').life,
    ).toBe(74)
    expect(totals('0.5.5/unique-mace.plain').mana).toBe(363)
    expect(totals('ee2/new-explicit-type-definitions.advanced').mana).toBe(90)
    expect(totals('0.5.5/rare-boots-fractured.advanced')).toMatchObject({
      energyShield: { fromMods: 51, property: 322 },
      life: 0,
    })
    expect(totals('0.5.5/rare-ring-crafted.advanced').life).toBe(89)
    expect(totals('synthetic/negative-lines-ring.advanced').life).toBe(-15)
  })

  test('an item with no energy shield has none from mods and a null property', () => {
    expect(totals('0.5.5/rare-body-armour.advanced').energyShield).toEqual({
      fromMods: 0,
      property: null,
    })
  })

  test('an item with no mods or properties totals zero', () => {
    expect(totals('0.5.5/currency-stack.either')).toEqual({
      dps: null,
      resistance: { elemental: 0, chaos: 0 },
      life: 0,
      mana: 0,
      energyShield: { fromMods: 0, property: null },
    })
  })

  test('the input is not mutated', () => {
    const item = fixtureItem('0.5.5/rare-ring-crafted.advanced')
    const copy = structuredClone(item)
    itemTotals(item)
    expect(item).toEqual(copy)
  })
})

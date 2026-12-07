import { describe, expect, test } from 'vitest'
import { readNamePlate, type NamePlateResult } from './name-plate.ts'
import { normalizeLines } from './normalize.ts'
import { splitSections } from './sections.ts'

function plateOf(text: string): NamePlateResult {
  return readNamePlate(splitSections(normalizeLines(text)).sections)
}

function okPlate(text: string) {
  const result = plateOf(text)
  if (!result.ok) throw new Error(result.message)
  return result.plate
}

describe('readNamePlate', () => {
  test('NP1: class, rarity, name and base type of a rare', () => {
    const plate = okPlate(
      'Item Class: Bows\nRarity: Rare\nOblivion Strike\nRider Bow\n--------\nItem Level: 80',
    )
    expect(plate).toMatchObject({
      itemClass: 'Bows',
      rarity: 'rare',
      rarityText: 'Rare',
      name: 'Oblivion Strike',
      baseType: { resolved: true, name: 'Rider Bow' },
      cannotUse: false,
      bodyStart: 1,
    })
  })

  test('NP2: a gem copied without Item Class has no itemClass', () => {
    const plate = okPlate('Rarity: Gem\nMirage Archer')
    expect(plate.itemClass).toBeUndefined()
    expect('itemClass' in plate).toBe(false)
    expect(plate).toMatchObject({
      rarity: 'gem',
      name: 'Mirage Archer',
      baseType: { resolved: true, name: 'Mirage Archer' },
    })
  })

  test('NP3: a first section without Rarity is not an item', () => {
    expect(plateOf('Item Class: Bows\nOblivion Strike').ok).toBe(false)
    expect(plateOf('hello world').ok).toBe(false)
    expect(plateOf('').ok).toBe(false)
  })

  test('NP4: a superior normal item drops Superior from the base type', () => {
    const plate = okPlate(
      'Item Class: Helmets\nRarity: Normal\nSuperior Divine Crown',
    )
    expect(plate.name).toBe('Superior Divine Crown')
    expect(plate.baseType).toEqual({ resolved: true, name: 'Divine Crown' })
  })

  test('NP5: an unidentified rare with one name line has a base and no name', () => {
    const plate = okPlate('Item Class: Wands\nRarity: Rare\nVolatile Wand')
    expect('name' in plate).toBe(false)
    expect(plate.baseType).toEqual({ resolved: true, name: 'Volatile Wand' })
  })

  test('NP6: the cannot-use line sets the flag and the names come from the next section', () => {
    const usable = okPlate(
      'Item Class: Bows\nRarity: Rare\nOblivion Strike\nRider Bow\n--------\nItem Level: 80',
    )
    const unusable = okPlate(
      'Item Class: Bows\nRarity: Rare\nYou cannot use this item. Its stats will be ignored\n--------\nOblivion Strike\nRider Bow\n--------\nItem Level: 80',
    )
    expect(unusable.cannotUse).toBe(true)
    expect(unusable.bodyStart).toBe(2)
    const strip = (plate: typeof usable) => ({
      ...plate,
      cannotUse: false,
      bodyStart: 0,
      claims: [],
    })
    expect(strip(unusable)).toEqual(strip(usable))
    expect(unusable.claims).toContainEqual({
      line: 2,
      owner: 'cannotUse',
      path: 'flags.cannotUse',
    })
  })

  test('NP7: an unknown rarity is other and keeps its text', () => {
    const plate = okPlate('Rarity: Divination Card\nThe Gambler')
    expect(plate.rarity).toBe('other')
    expect(plate.rarityText).toBe('Divination Card')
  })

  test('NP8: three name lines are not an item', () => {
    const result = plateOf('Rarity: Rare\nA\nB\nC')
    expect(result).toEqual({
      ok: false,
      message: 'the item has 3 name lines, expected 1 or 2',
    })
  })

  test('NP8b: no name line is not an item', () => {
    expect(plateOf('Rarity: Rare').ok).toBe(false)
  })

  test('NP9: a one-line currency name is both name and base type', () => {
    const plate = okPlate(
      'Item Class: Uncut Skill Gems\nRarity: Currency\nUncut Skill Gem (Level 19)',
    )
    expect(plate.name).toBe('Uncut Skill Gem (Level 19)')
    expect(plate.baseType).toEqual({
      resolved: true,
      name: 'Uncut Skill Gem (Level 19)',
    })
  })

  test('a magic name line is kept for the magic-name step', () => {
    const plate = okPlate(
      'Item Class: Rings\nRarity: Magic\nSapphire Ring of the Whale',
    )
    expect(plate.magicNameLine).toBe('Sapphire Ring of the Whale')
    expect(plate.name).toBe('Sapphire Ring of the Whale')
    expect(plate.baseType).toEqual({ resolved: false })
  })

  test('NP10: a rarity word that names an Object member is other', () => {
    for (const word of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect(okPlate(`Rarity: ${word}\nFoo`).rarity, word).toBe('other')
    }
  })
})

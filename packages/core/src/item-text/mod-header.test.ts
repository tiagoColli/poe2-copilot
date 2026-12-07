import { describe, expect, test } from 'vitest'
import { readModHeader } from './mod-header.ts'

describe('readModHeader', () => {
  test('H1: prefix with name, tier and tags', () => {
    const text =
      '{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }'
    expect(readModHeader(text)).toEqual({
      text,
      kind: 'prefix',
      name: 'Shocking',
      tier: 4,
      tags: ['Damage', 'Elemental', 'Lightning', 'Attack'],
    })
  })

  test('H2: implicit without name, tier or tags', () => {
    expect(readModHeader('{ Implicit Modifier }')).toEqual({
      text: '{ Implicit Modifier }',
      kind: 'implicit',
      tags: [],
    })
  })

  test('H3: unique with tags', () => {
    expect(readModHeader('{ Unique Modifier — Mana }')).toMatchObject({
      kind: 'unique',
      tags: ['Mana'],
    })
  })

  test('H4: suffix without tier', () => {
    const header = readModHeader(
      '{ Suffix Modifier "of Infamy" — Attack, Speed }',
    )
    expect(header).toMatchObject({
      kind: 'suffix',
      name: 'of Infamy',
      tags: ['Attack', 'Speed'],
    })
    expect(header !== undefined && 'tier' in header).toBe(false)
  })

  test('H5: suffix without tags', () => {
    expect(
      readModHeader('{ Suffix Modifier "of the Sniper" (Tier: 1) }'),
    ).toMatchObject({
      kind: 'suffix',
      name: 'of the Sniper',
      tier: 1,
      tags: [],
    })
  })

  test('H6: fractured prefix', () => {
    expect(
      readModHeader(
        '{ Fractured Prefix Modifier "Electrocuting" (Tier: 2) — Damage, Elemental, Lightning, Attack }',
      ),
    ).toMatchObject({ kind: 'prefix', sourcePrefix: 'fractured', tier: 2 })
  })

  test('H7: desecrated and crafted', () => {
    expect(
      readModHeader(
        '{ Desecrated Suffix Modifier "of Amanamu" (Tier: 1) — Elemental, Fire, Chaos, Resistance }',
      ),
    ).toMatchObject({ kind: 'suffix', sourcePrefix: 'desecrated' })
    expect(
      readModHeader(
        '{ Crafted Prefix Modifier "Razor-sharp" (Tier: 3) — Damage, Physical, Attack }',
      ),
    ).toMatchObject({ kind: 'prefix', sourcePrefix: 'crafted' })
  })

  test('H8: implicit with a tag', () => {
    expect(readModHeader('{ Implicit Modifier — Attack }')).toMatchObject({
      kind: 'implicit',
      tags: ['Attack'],
    })
  })

  test('H9: an unknown or unclosed header is not a header', () => {
    expect(readModHeader('{ Weird Thing }')).toBeUndefined()
    expect(readModHeader('{ Prefix Modifier "Unclosed')).toBeUndefined()
    expect(readModHeader('{ }')).toBeUndefined()
  })

  test('H10: tier and rank', () => {
    expect(
      readModHeader(
        '{ Implicit Modifier "Eldritch" (Tier: 2) (Rank: 3) — Life }',
      ),
    ).toMatchObject({
      kind: 'implicit',
      name: 'Eldritch',
      tier: 2,
      rank: 3,
      tags: ['Life'],
    })
  })

  test('H16: Enhancement and Corruption Enhancement are enchant headers', () => {
    expect(readModHeader('{ Enhancement }')).toEqual({
      text: '{ Enhancement }',
      kind: 'enchant',
      tags: [],
    })
    expect(readModHeader('{ Corruption Enhancement — Life }')).toMatchObject({
      kind: 'enchant',
      tags: ['Life'],
    })
  })

  test('H17: stacked source words give one source, Fractured before Desecrated before Crafted', () => {
    expect(
      readModHeader(
        '{ Fractured Crafted Suffix Modifier "of Archaeology" (Tier: 1) }',
      ),
    ).toMatchObject({
      kind: 'suffix',
      sourcePrefix: 'fractured',
      name: 'of Archaeology',
      tier: 1,
    })
    expect(
      readModHeader('{ Crafted Desecrated Prefix Modifier "Dauntless" }'),
    ).toMatchObject({ kind: 'prefix', sourcePrefix: 'desecrated' })
    expect(
      readModHeader('{ Desecrated Fractured Prefix Modifier "Dauntless" }'),
    ).toMatchObject({ kind: 'prefix', sourcePrefix: 'fractured' })
    expect(
      readModHeader('{ Fractured Desecrated Prefix Modifier "Dauntless" }'),
    ).toMatchObject({ kind: 'prefix', sourcePrefix: 'fractured' })
  })

  test('H18: Vaal Unique Modifier is a unique header', () => {
    expect(readModHeader('{ Vaal Unique Modifier — Life }')).toMatchObject({
      kind: 'unique',
      tags: ['Life'],
    })
  })

  test('H19: a header can carry a level, alone or with its tier or rank', () => {
    expect(
      readModHeader('{ Prefix Modifier "Hale" (Tier: 2, Lvl: 45) — Life }'),
    ).toMatchObject({ kind: 'prefix', tier: 2, level: 45, tags: ['Life'] })
    expect(
      readModHeader('{ Implicit Modifier "Eldritch" (Rank: 3, Lvl: 60) }'),
    ).toMatchObject({ kind: 'implicit', rank: 3, level: 60 })
    expect(
      readModHeader('{ Prefix Modifier "Hale" (Lvl: 45) — Life }'),
    ).toEqual({
      text: '{ Prefix Modifier "Hale" (Lvl: 45) — Life }',
      kind: 'prefix',
      name: 'Hale',
      level: 45,
      tags: ['Life'],
    })
    expect(readModHeader('{ Implicit Modifier (Lvl: 60) }')).toMatchObject({
      kind: 'implicit',
      level: 60,
    })
  })

  test('H20: a word that only starts like an enchant header is not one', () => {
    expect(readModHeader('{ Enhancement Pack }')).toBeUndefined()
    expect(readModHeader('{ Corruption }')).toBeUndefined()
    expect(readModHeader('{ Fake Enhancement }')).toBeUndefined()
  })

  test('H11: text after a second dash is a note, not a tag', () => {
    const text = '{ Unique Modifier — Damage, Elemental, Cold — 20% Increased }'
    expect(readModHeader(text)).toEqual({
      text,
      kind: 'unique',
      tags: ['Damage', 'Elemental', 'Cold'],
      note: '20% Increased',
    })
  })
})

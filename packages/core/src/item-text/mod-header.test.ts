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
})

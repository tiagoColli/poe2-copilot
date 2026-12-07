import { describe, expect, test } from 'vitest'
import { NO_HEADER } from './mods.ts'
import {
  DUPLICATE_SECTION,
  parseItemText,
  parseItemTextTraced,
} from './parse.ts'
import type {
  ItemMod,
  ModHeader,
  ModValue,
  ParsedItem,
  ParseItemTextOptions,
  ParseItemTextResult,
} from './types.ts'

// Exiled Exchange 2 test items (MIT), renderer/specs/Parser/items.ts at a8db4674.
const RARE_ITEM = `Item Class: Bows
Rarity: Rare
Oblivion Strike
Rider Bow
--------
Physical Damage: 36-61
Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 51, 103 (augmented) Dex
--------
Item Level: 80
--------
{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
Adds 5(1-5) to 82(62-89) Lightning Damage
{ Prefix Modifier "Scorching" (Tier: 5) — Damage, Elemental, Fire, Attack }
Adds 27(20-30) to 36(31-46) Fire Damage
{ Prefix Modifier "Icy" (Tier: 8) — Damage, Elemental, Cold, Attack }
Adds 9(6-9) to 13(10-15) Cold Damage
{ Suffix Modifier "of Radiance" (Tier: 1) — Attack }
+57(41-60) to Accuracy Rating
15% increased Light Radius
`

const UNIQUE_ITEM = `Item Class: Foci
Rarity: Unique
The Eternal Spark
Crystal Focus
--------
Energy Shield: 44 (augmented)
--------
Requires: Level 26, 43 (augmented) Int
--------
Item Level: 81
--------
{ Unique Modifier — Defences }
56(50-70)% increased Energy Shield
{ Unique Modifier — Mana }
40% increased Mana Regeneration Rate while stationary
{ Unique Modifier — Elemental, Lightning, Resistance }
+26(20-30)% to Lightning Resistance
{ Unique Modifier — Elemental, Lightning, Resistance }
+5% to Maximum Lightning Resistance
{ Unique Modifier — Mana }
40% increased Mana Regeneration Rate
--------
A flash of blue, a stormcloud's kiss,
her motionless dance the pulse of bliss
`

const ALL_MODIFIER_TYPES = `Item Class: Crossbows
Rarity: Rare
Storm Core
Gemini Crossbow
--------
Quality: +20% (augmented)
Physical Damage: 74-231 (augmented)
Lightning Damage: 10-273 (lightning)
Critical Hit Chance: 5.00%
Attacks per Second: 1.89 (augmented)
Reload Time: 0.93 (augmented)
--------
Requires: Level 78, 89 Str, 89 Dex
--------
Sockets: S S
--------
Item Level: 80
--------
45% increased Elemental Damage with Attacks (enchant)
--------
18% increased Physical Damage (rune)
Gain 30 Mana per enemy killed (rune)
--------
{ Implicit Modifier — Attack }
Loads an additional bolt
--------
Grants Skill: Level 18 Cackling Companions
--------
{ Fractured Prefix Modifier "Electrocuting" (Tier: 2) — Damage, Elemental, Lightning, Attack }
Adds 10(1-16) to 273(239-300) Lightning Damage
{ Prefix Modifier "Razor-sharp" (Tier: 3) — Damage, Physical, Attack }
Adds 24(23-35) to 51(39-59) Physical Damage
{ Prefix Modifier "Overpowering" (Tier: 2) — Damage, Elemental, Attack }
109(100-119)% increased Elemental Damage with Attacks
{ Suffix Modifier "of the Drought" (Tier: 1) — Mana, Physical, Attack }
Leeches 7.59(7-7.9)% of Physical Damage as Mana
{ Desecrated Suffix Modifier "of Siphoning" (Tier: 3) — Mana }
Gain 21(21-27) Mana per enemy killed
{ Suffix Modifier "of Acclaim" (Tier: 1) — Attack, Speed }
18(17-19)% increased Attack Speed
--------
Corrupted
--------
Fractured Item
`

const TABLET = `Item Class: Tablet
Rarity: Rare
Planar Challenge
Delirium Precursor Tablet
--------
Item Level: 84
--------
{ Implicit Modifier }
Adds a Mirror of Delirium to a Map
17 uses remaining
--------
{ Prefix Modifier "Breeding" }
7(4-10)% increased Pack Size in Map
{ Prefix Modifier "Teeming" }
Map has 16(25-70)% increased Magic Monsters
{ Suffix Modifier "of the Simulacrum" (Tier: 1) }
6(10-30)% increased Stack size of Simulacrum Splinters found in Map
{ Suffix Modifier "of Phobia" (Tier: 1) }
Delirium Encounters in Map are 5(10-30)% more likely to spawn Unique Bosses
--------
Can be used in a personal Map Device to add modifiers to a Map.
--------
Corrupted
--------
Note: ~b/o 1 exalted
`

const META_GEM = `Rarity: Gem
Mirage Archer
--------
Buff, Persistent, Trigger, Duration, Meta
Level: 14
Reservation: 60 Spirit
--------
Requires: Level 58, 103 Dex
Requires: Spear, Bow, Crossbow
--------
Sockets: G G G G
--------
While active, dodge rolling will create a Mirage that uses socketed ranged Attacks for a short duration, then vanish.
--------
Support
--------
Mirages deal 30% less Damage
Socketed Skills cannot consume Charges
--------
Mirage
--------
Cooldown Time: 10.00s
--------
Mirage duration is 5.7 seconds
--------
Place one or more Skill Gems into this Meta Gem's sockets in the Skills Panel. The socketed Skills will be incorporated into the Meta Gem's effect.
`

const MAGIC_ITEM = `Item Class: Two Hand Maces
Rarity: Magic
Crackling Temple Maul of the Brute
--------
Physical Damage: 35-72
Lightning Damage: 1-50 (lightning)
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 28, 57 (augmented) Str
--------
Item Level: 32
--------
{ Prefix Modifier "Crackling" (Tier: 7) — Damage, Elemental, Lightning, Attack }
Adds 1(1-4) to 50(46-66) Lightning Damage
{ Suffix Modifier "of the Brute" (Tier: 8) — Attribute }
+8(5-8) to Strength
`

const CURRENCY = `Item Class: Stackable Currency
Rarity: Currency
Exalted Orb
--------
Stack Size: 7/20
--------
Augments a Rare item with a new random modifier
--------
Right click this item then left click a Rare item to apply it. Rare items can have up to six random modifiers.
`

const CHARM = `Item Class: Charms
Rarity: Magic
Raindancer's Golden Charm of the Sylvan
--------
Lasts 1 Second
Consumes 80 of 80 Charges on use
Currently has 0 Charges
15% increased Rarity of Items found
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier }
Used when you kill a Rare or Unique enemy — Unscalable Value
--------
{ Prefix Modifier "Raindancer's" (Tier: 1) — Charm, Mana }
Recover 258(230-300) Mana when Used
{ Suffix Modifier "of the Sylvan" (Tier: 1) }
Gains 0.25 Charges per Second
--------
Used automatically when condition is met. Can only hold charges while in belt. Refill at Wells or by killing monsters.
`

const SOUL_CORE = `Item Class: Augment
Rarity: Currency
Atmohua's Soul Core of Retreat
--------
Stack Size: 1/10
Soul Core
Limited to: 1
--------
Requires: Level 50
--------
Place into an empty Augment Socket in a Body Armour or a Focus to apply its effect to that item.
`

const PLAIN_UNIQUE_WITH_RUNES = `Item Class: Two Hand Maces
Rarity: Unique
Twisted Empyrean
Runemastered Aberrant Sledge
--------
Physical Damage: 471-983 (augmented)
--------
Requires: Level 78, 163 Str
--------
Item Level: 84
--------
60% increased Physical Damage (rune)
--------
100% increased Physical Damage
Adds 158 to 395 Cold Damage
--------
Infinite mutations over endless eons borne upon it in a singular moment.
--------
Corrupted
`

// Example: `Adds 5(1-5) to` → `Adds 5 to`
const RANGE = /\((-?[\d.,]+)-(-?[\d.,]+)\)/g

function plainCopy(advanced: string): string {
  return advanced
    .split('\n')
    .filter(line => !(line.startsWith('{ ') && line.endsWith(' }')))
    .map(line => line.replace(RANGE, ''))
    .join('\n')
}

function itemOf(result: ParseItemTextResult): ParsedItem {
  if (!result.ok)
    throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.item
}

function parsed(text: string, baseTypes?: readonly string[]): ParsedItem {
  return itemOf(
    parseItemText(text, baseTypes === undefined ? {} : { baseTypes }),
  )
}

function ranged(value: number, from: number, to: number): ModValue {
  return { value, range: { from, to } }
}

function headed(
  header: ModHeader,
  lines: readonly (readonly [string, string, ModValue[]])[],
): ItemMod {
  const modLines = lines.map(([text, template, values]) => ({
    text,
    template,
    values,
  }))
  return {
    source: 'explicit',
    ...(header.kind === 'prefix' || header.kind === 'suffix'
      ? { type: header.kind }
      : {}),
    header,
    text: modLines.map(line => line.text).join('\n'),
    template: modLines.map(line => line.template).join('\n'),
    values: modLines.flatMap(line => line.values),
    lines: modLines,
    reminderText: [],
  }
}

const NO_FLAGS = {
  corrupted: false,
  unidentified: false,
  mirrored: false,
  sanctified: false,
  fractured: false,
  unmodifiable: false,
  cannotUse: false,
}

describe('parseItemText', () => {
  test('P1: a rare bow gives class, rarity, name, base type, properties, requirements, item level, mods and flags', () => {
    expect(parseItemText(RARE_ITEM)).toEqual({
      ok: true,
      item: {
        format: 'advanced',
        itemClass: 'Bows',
        rarity: 'rare',
        rarityText: 'Rare',
        name: 'Oblivion Strike',
        baseType: { resolved: true, name: 'Rider Bow' },
        properties: [
          {
            text: 'Physical Damage: 36-61',
            name: 'Physical Damage',
            value: '36-61',
            augmented: false,
            parts: [{ min: 36, max: 61 }],
          },
          {
            text: 'Elemental Damage: 27-36 (fire), 9-13 (cold), 5-82 (lightning)',
            name: 'Elemental Damage',
            value: '27-36 (fire), 9-13 (cold), 5-82 (lightning)',
            augmented: false,
            parts: [
              { min: 27, max: 36, tag: 'fire' },
              { min: 9, max: 13, tag: 'cold' },
              { min: 5, max: 82, tag: 'lightning' },
            ],
          },
          {
            text: 'Critical Hit Chance: 5.00%',
            name: 'Critical Hit Chance',
            value: '5.00%',
            augmented: false,
            parts: [{ min: 5, max: 5 }],
          },
          {
            text: 'Attacks per Second: 1.20',
            name: 'Attacks per Second',
            value: '1.20',
            augmented: false,
            parts: [{ min: 1.2, max: 1.2 }],
          },
        ],
        requirements: {
          level: 51,
          dexterity: 103,
          augmented: ['dexterity'],
          unmet: [],
          other: [],
          lines: ['Requires: Level 51, 103 (augmented) Dex'],
        },
        itemLevel: 80,
        grantedSkills: [],
        flags: NO_FLAGS,
        mods: [
          headed(
            {
              text: '{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }',
              kind: 'prefix',
              name: 'Shocking',
              tier: 4,
              tags: ['Damage', 'Elemental', 'Lightning', 'Attack'],
            },
            [
              [
                'Adds 5(1-5) to 82(62-89) Lightning Damage',
                'Adds # to # Lightning Damage',
                [ranged(5, 1, 5), ranged(82, 62, 89)],
              ],
            ],
          ),
          headed(
            {
              text: '{ Prefix Modifier "Scorching" (Tier: 5) — Damage, Elemental, Fire, Attack }',
              kind: 'prefix',
              name: 'Scorching',
              tier: 5,
              tags: ['Damage', 'Elemental', 'Fire', 'Attack'],
            },
            [
              [
                'Adds 27(20-30) to 36(31-46) Fire Damage',
                'Adds # to # Fire Damage',
                [ranged(27, 20, 30), ranged(36, 31, 46)],
              ],
            ],
          ),
          headed(
            {
              text: '{ Prefix Modifier "Icy" (Tier: 8) — Damage, Elemental, Cold, Attack }',
              kind: 'prefix',
              name: 'Icy',
              tier: 8,
              tags: ['Damage', 'Elemental', 'Cold', 'Attack'],
            },
            [
              [
                'Adds 9(6-9) to 13(10-15) Cold Damage',
                'Adds # to # Cold Damage',
                [ranged(9, 6, 9), ranged(13, 10, 15)],
              ],
            ],
          ),
          headed(
            {
              text: '{ Suffix Modifier "of Radiance" (Tier: 1) — Attack }',
              kind: 'suffix',
              name: 'of Radiance',
              tier: 1,
              tags: ['Attack'],
            },
            [
              [
                '+57(41-60) to Accuracy Rating',
                '+# to Accuracy Rating',
                [ranged(57, 41, 60)],
              ],
              [
                '15% increased Light Radius',
                '#% increased Light Radius',
                [{ value: 15 }],
              ],
            ],
          ),
        ],
        description: [],
        flavourText: [],
        unparsedLines: [],
      },
    })
  })

  test('P2: a unique has its mods and its flavour text', () => {
    const item = parsed(UNIQUE_ITEM)
    expect(item.rarity).toBe('unique')
    expect(item.name).toBe('The Eternal Spark')
    expect(item.baseType).toEqual({ resolved: true, name: 'Crystal Focus' })
    expect(item.mods).toHaveLength(5)
    expect(item.mods.every(mod => mod.source === 'explicit')).toBe(true)
    expect(item.mods.map(mod => mod.header?.kind)).toEqual(
      Array(5).fill('unique'),
    )
    expect(item.mods[0]?.type).toBeUndefined()
    expect(item.flavourText).toEqual([
      "A flash of blue, a stormcloud's kiss,",
      'her motionless dance the pulse of bliss',
    ])
    expect(item.description).toEqual([])
    expect(item.unparsedLines).toEqual([])
  })

  test('P3: every kind of mod source on one item', () => {
    const item = parsed(ALL_MODIFIER_TYPES)
    expect(item.mods.map(mod => mod.source)).toEqual([
      'enchant',
      'rune',
      'rune',
      'implicit',
      'fractured',
      'explicit',
      'explicit',
      'explicit',
      'desecrated',
      'explicit',
    ])
    expect(item.grantedSkills).toEqual(['Level 18 Cackling Companions'])
    expect(item.sockets).toEqual(['S', 'S'])
    expect(item.flags).toEqual({
      ...NO_FLAGS,
      corrupted: true,
      fractured: true,
    })
    expect(item.properties).toHaveLength(6)
    expect(item.requirements).toMatchObject({
      level: 78,
      strength: 89,
      dexterity: 89,
    })
    expect(item.unparsedLines).toEqual([])
    expect(item.format).toBe('advanced')
  })

  test('P4: plain copy of the rare bow has no header, tier, name, tags or range on any mod', () => {
    const item = parsed(plainCopy(RARE_ITEM))
    expect(item.format).toBe('plain')
    expect(item.mods.map(mod => mod.text)).toEqual([
      'Adds 5 to 82 Lightning Damage',
      'Adds 27 to 36 Fire Damage',
      'Adds 9 to 13 Cold Damage',
      '+57 to Accuracy Rating',
      '15% increased Light Radius',
    ])
    for (const mod of item.mods) {
      expect(mod.header).toBeUndefined()
      expect(mod.type).toBeUndefined()
      expect(mod.lines).toHaveLength(1)
      expect(mod.values.every(value => value.range === undefined)).toBe(true)
    }
    expect(item.mods[0]?.values).toEqual([{ value: 5 }, { value: 82 }])
    expect(item.unparsedLines).toEqual([])
  })

  test('P5: a tablet has a description and a note', () => {
    const item = parsed(TABLET)
    expect(item.description).toEqual([
      'Can be used in a personal Map Device to add modifiers to a Map.',
    ])
    expect(item.note).toBe('~b/o 1 exalted')
    expect(item.flags.corrupted).toBe(true)
    expect(item.mods[0]).toMatchObject({
      source: 'implicit',
      text: 'Adds a Mirror of Delirium to a Map\n17 uses remaining',
    })
    expect(item.mods).toHaveLength(5)
    expect(item.unparsedLines).toEqual([])
  })

  test('P6–P8: empty text, prose and trade2 JSON return not-an-item', () => {
    for (const text of [
      '',
      'hello world',
      JSON.stringify({
        result: [{ id: 'abc', item: { name: 'Oblivion Strike', ilvl: 80 } }],
      }),
    ]) {
      const result = parseItemText(text)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.error.code).toBe('not-an-item')
    }
  })

  test('P9: an unknown header-less section in advanced text goes to unparsedLines and the rest parses', () => {
    const withNew = RARE_ITEM.replace(
      'Item Level: 80\n',
      'Item Level: 80\n--------\nBrand New 1.0 Thing\n',
    )
    const item = parsed(withNew)
    expect(item.unparsedLines).toEqual([
      { text: 'Brand New 1.0 Thing', section: 4, reason: NO_HEADER },
    ])
    expect({ ...item, unparsedLines: [] }).toEqual(parsed(RARE_ITEM))
  })

  test('P10: CRLF and trailing spaces, built in code, give the same result', () => {
    const messy = RARE_ITEM.split('\n')
      .map(line => `${line}  \t`)
      .join('\r\n')
    expect(parseItemText(messy)).toEqual(parseItemText(RARE_ITEM))
  })

  test('P11: a throwing recognizer returns internal, not a throw', () => {
    const throwing = new Proxy([] as string[], {
      get(target, key, receiver) {
        if (key === Symbol.iterator) throw new Error(`secret ${RARE_ITEM}`)
        return Reflect.get(target, key, receiver) as unknown
      },
    })
    const result = parseItemText(RARE_ITEM, { baseTypes: throwing })
    expect(result).toEqual({
      ok: false,
      error: { code: 'internal', message: 'item text parser failed: Error' },
    })
  })

  test('P12: a value that is not a string is not an item', () => {
    const result = parseItemText(42 as unknown as string)
    expect(result).toEqual({
      ok: false,
      error: { code: 'not-an-item', message: 'the input is not text' },
    })
  })

  test('P13: a currency stack has its stack size and description and no mods', () => {
    const item = parsed(CURRENCY)
    expect(item.rarity).toBe('currency')
    expect(item.stack).toEqual({ size: 7, max: 20 })
    expect(item.description).toEqual([
      'Augments a Rare item with a new random modifier',
      'Right click this item then left click a Rare item to apply it. Rare items can have up to six random modifiers.',
    ])
    expect(item.mods).toEqual([])
    expect(item.format).toBe('either')
  })

  test('P14: a meta gem has tags, level, requirements and sockets and no mods', () => {
    const item = parsed(META_GEM)
    expect(item.itemClass).toBeUndefined()
    expect(item.gem?.tags).toEqual([
      'Buff',
      'Persistent',
      'Trigger',
      'Duration',
      'Meta',
    ])
    expect(item.gem?.level).toBe(14)
    expect(item.gem?.text).toHaveLength(7)
    expect(item.gem?.text[4]).toEqual(['Cooldown Time: 10.00s'])
    expect(item.properties.map(property => property.name)).toEqual([
      'Reservation',
    ])
    expect(item.requirements.lines).toHaveLength(2)
    expect(item.requirements.other).toEqual(['Spear', 'Bow', 'Crossbow'])
    expect(item.sockets).toEqual(['G', 'G', 'G', 'G'])
    expect(item.mods).toEqual([])
    expect(item.unparsedLines).toEqual([])
  })

  test('P15: parseItemText passes baseTypes through: plain with a list resolves Temple Maul, plain without one is unresolved, advanced needs no list', () => {
    const plain = plainCopy(MAGIC_ITEM)
    const withList = parsed(plain, ['Maul', 'Temple Maul'])
    expect(withList.baseType).toEqual({ resolved: true, name: 'Temple Maul' })
    expect(withList.name).toBe('Crackling Temple Maul of the Brute')

    const withoutList = parsed(plain)
    expect(withoutList.baseType).toEqual({ resolved: false })
    expect(withoutList.name).toBe('Crackling Temple Maul of the Brute')

    expect(parsed(MAGIC_ITEM).baseType).toEqual({
      resolved: true,
      name: 'Temple Maul',
    })
  })

  test('P16: advanced unique flavour ending in a full stop is still flavour', () => {
    const text = UNIQUE_ITEM.replace(
      "A flash of blue, a stormcloud's kiss,\nher motionless dance the pulse of bliss",
      'Fortune favours the brave.',
    )
    const item = parsed(text)
    expect(item.flavourText).toEqual(['Fortune favours the brave.'])
    expect(item.description).toEqual([])
  })

  test('P17: plain unique with a one-line flavour ending in a full stop puts it in description', () => {
    const text = plainCopy(
      UNIQUE_ITEM.replace(
        "A flash of blue, a stormcloud's kiss,\nher motionless dance the pulse of bliss",
        'Fortune favours the brave.',
      ),
    )
    const item = parsed(text)
    expect(item.description).toEqual(['Fortune favours the brave.'])
    expect(item.flavourText).toEqual([])
  })

  test('P21: a second item level, sockets, stack size or note section is unparsed and the first value stays', () => {
    const extra = ['Item Level: 99', 'Sockets: S S S', 'Note: ~price 9 exalted']
    const item = parsed(
      `${RARE_ITEM}--------\nSockets: S\n--------\nNote: ~b/o 1 aug\n${extra.map(line => `--------\n${line}\n`).join('')}`,
    )
    expect(item.itemLevel).toBe(80)
    expect(item.sockets).toEqual(['S'])
    expect(item.note).toBe('~b/o 1 aug')
    expect(item.unparsedLines).toEqual([
      { text: 'Item Level: 99', section: 7, reason: DUPLICATE_SECTION },
      { text: 'Sockets: S S S', section: 8, reason: DUPLICATE_SECTION },
      { text: 'Note: ~price 9 exalted', section: 9, reason: DUPLICATE_SECTION },
    ])

    const currency = parsed(
      `${CURRENCY}--------\nStack Size: 9/20\nLimited to: 1\n`,
    )
    expect(currency.stack).toEqual({ size: 7, max: 20 })
    expect(currency.unparsedLines.map(line => line.text)).toEqual([
      'Stack Size: 9/20',
      'Limited to: 1',
    ])
  })

  test('P22: a byte order mark and indentation on every line give the same result', () => {
    const indented = RARE_ITEM.split('\n')
      .map(line => (line === '' ? line : `    ${line}`))
      .join('\n')
    expect(parseItemText(`\uFEFF${indented}`)).toEqual(parseItemText(RARE_ITEM))
  })

  test('P23: null options read as no options', () => {
    expect(
      parseItemText(RARE_ITEM, null as unknown as ParseItemTextOptions),
    ).toEqual(parseItemText(RARE_ITEM))
  })

  test('P24: the cannot-use line sets the flag and the item is otherwise the same', () => {
    const unusable = RARE_ITEM.replace(
      'Rarity: Rare\n',
      'Rarity: Rare\nYou cannot use this item. Its stats will be ignored\n--------\n',
    )
    const usable = parsed(RARE_ITEM)
    expect(parsed(unusable)).toEqual({
      ...usable,
      flags: { ...usable.flags, cannotUse: true },
    })
  })

  test('P25: after the last header of an advanced unique, the first plain section is flavour, later ones description, and a rune section stays a mod', () => {
    const flavour = [
      "A flash of blue, a stormcloud's kiss,",
      'her motionless dance the pulse of bliss',
    ]
    const withRune = UNIQUE_ITEM.replace(
      `--------\n${flavour[0] ?? ''}`,
      `--------\n20% increased Mana Regeneration Rate (rune)\n--------\n${flavour[0] ?? ''}`,
    )
    const item = parsed(
      `${withRune}--------\nA second section after the flavour\n`,
    )
    expect(item.flavourText).toEqual(flavour)
    expect(item.description).toEqual(['A second section after the flavour'])
    expect(item.mods.at(-1)).toMatchObject({
      source: 'rune',
      text: '20% increased Mana Regeneration Rate (rune)',
    })
  })

  test('P26: lines that name Object members are read as text, not as keys', () => {
    const odd = parsed('Rarity: constructor\nFoo')
    expect(odd.rarity).toBe('other')
    expect(JSON.parse(JSON.stringify(odd))).toEqual(odd)

    const item = parsed(`${RARE_ITEM}--------\ntoString\n`)
    expect(item.flags).toEqual(NO_FLAGS)
    expect(item.unparsedLines.map(line => line.text)).toEqual(['toString'])
  })

  test('P27: Twice Corrupted sets corrupted and twiceCorrupted; Corrupted alone leaves the second out', () => {
    const twice = parsed(`${RARE_ITEM}--------\nTwice Corrupted\n`)
    expect(twice.flags).toMatchObject({ corrupted: true, twiceCorrupted: true })
    expect(twice.unparsedLines).toEqual([])
    const once = parsed(`${RARE_ITEM}--------\nCorrupted\n`)
    expect(once.flags.corrupted).toBe(true)
    expect(once.flags).not.toHaveProperty('twiceCorrupted')
  })

  test('P28: a corruption enhancement and a stacked fractured suffix are mods, not unparsed lines', () => {
    const item = parsed(`Item Class: Amulets
Rarity: Rare
Loath Locket
Gold Amulet
--------
Item Level: 81
--------
{ Corruption Enhancement — Life }
+38(30-40) to maximum Life
--------
{ Enhancement }
Allocates Efficient Inscriptions — Unscalable Value
--------
{ Fractured Crafted Suffix Modifier "of Archaeology" (Tier: 1) }
15(15-18)% increased Rarity of Items found
`)
    expect(item.unparsedLines).toEqual([])
    expect(item.mods.map(mod => mod.source)).toEqual([
      'enchant',
      'enchant',
      'fractured',
    ])
    expect(item.mods[2]?.type).toBe('suffix')
  })

  test('P18: a charm without quality has its first section as properties', () => {
    const item = parsed(CHARM)
    expect(item.properties.map(property => property.text)).toEqual([
      'Lasts 1 Second',
      'Consumes 80 of 80 Charges on use',
      'Currently has 0 Charges',
      '15% increased Rarity of Items found',
    ])
    expect(item.mods.map(mod => mod.source)).toEqual([
      'implicit',
      'explicit',
      'explicit',
    ])
    expect(item.baseType).toEqual({ resolved: true, name: 'Golden Charm' })
    expect(item.unparsedLines).toEqual([])
  })

  test('P19: the lines after Stack Size in its section are properties', () => {
    const item = parsed(SOUL_CORE)
    expect(item.stack).toEqual({ size: 1, max: 10 })
    expect(item.properties.slice(0, 2)).toEqual([
      { text: 'Soul Core', augmented: false, parts: [] },
      {
        text: 'Limited to: 1',
        name: 'Limited to',
        value: '1',
        augmented: false,
        parts: [{ min: 1, max: 1 }],
      },
    ])
    expect(item.requirements.level).toBe(50)
    expect(item.unparsedLines).toEqual([])
  })

  test('P20: a plain unique with rune lines and a one-line flavour ending in a full stop keeps every mod', () => {
    const item = parsed(PLAIN_UNIQUE_WITH_RUNES)
    expect(item.format).toBe('plain')
    expect(item.mods.map(mod => [mod.source, mod.text])).toEqual([
      ['rune', '60% increased Physical Damage (rune)'],
      ['explicit', '100% increased Physical Damage'],
      ['explicit', 'Adds 158 to 395 Cold Damage'],
    ])
    expect(item.flavourText).toEqual([])
    expect(item.description).toEqual([
      'Infinite mutations over endless eons borne upon it in a singular moment.',
    ])
    expect(item.flags.corrupted).toBe(true)
  })

  test('a plain unique keeps its last section as flavour', () => {
    const item = parsed(plainCopy(UNIQUE_ITEM))
    expect(item.format).toBe('plain')
    expect(item.flavourText).toHaveLength(2)
    expect(item.mods).toHaveLength(5)
  })

  test('the trace gives every line one owner', () => {
    const { trace } = parseItemTextTraced(ALL_MODIFIER_TYPES)
    const lineCount = ALL_MODIFIER_TYPES.split('\n').length - 1
    expect(trace.map(entry => entry.line)).toEqual(
      Array.from({ length: lineCount }, (_, i) => i),
    )
    expect(trace.filter(entry => entry.owner === 'unparsed')).toEqual([])
  })
})

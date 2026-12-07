import { describe, expect, test } from 'vitest'
import { ZodError } from 'zod'
import { repoeDatasets, type RepoeDataset } from './repoe.ts'
import {
  repoeRecordEntries,
  repoeSeeds,
  repoeTrimOrder,
  repoeTrims,
} from './repoe-fixtures.ts'

const ARMOUR = 'Metadata/Items/Armours/BodyArmours/FourBodyStr1'
const RING = 'Metadata/Items/Rings/FourRing1'
const MACE =
  'Metadata/Items/Weapons/OneHandWeapons/OneHandMaces/FourOneHandMace1'
const MACE_2 =
  'Metadata/Items/Weapons/OneHandWeapons/OneHandMaces/FourOneHandMace2'
const BOW = 'Metadata/Items/Weapons/TwoHandWeapons/Bows/FourBow1'
const maceTags = repoeSeeds.maceTagSet.split(',')

function mod(generationType: string, level: number, stat: string) {
  return {
    domain: 'item',
    generation_type: generationType,
    type: 'T',
    required_level: level,
    stats: [{ id: stat, min: 1, max: 2 }],
  }
}

function translation(...ids: string[]) {
  return {
    ids,
    English: [
      {
        condition: ids.map(() => ({})),
        format: ids.map(() => '#'),
        index_handlers: ids.map(() => ['negate']),
        string: ids.map((_id, i) => `{${String(i)}}`).join(' '),
      },
    ],
  }
}

function syntheticExport(): Record<RepoeDataset, unknown> {
  return {
    base_items: {
      [ARMOUR]: {
        item_class: 'Body Armour',
        tags: ['str_armour', 'body_armour', 'default'],
        implicits: [],
      },
      [RING]: {
        item_class: 'Ring',
        tags: ['ring', 'default'],
        implicits: ['RingImplicitPhysicalDamage1'],
      },
      [MACE]: { item_class: 'One Hand Mace', tags: maceTags, implicits: [] },
      [MACE_2]: { item_class: 'One Hand Mace', tags: maceTags, implicits: [] },
      [BOW]: { item_class: 'Bow', tags: ['bow', 'default'], implicits: [] },
    },
    item_classes: {
      'Body Armour': { name: 'Body Armours' },
      Ring: { name: 'Rings' },
      'One Hand Mace': { name: 'One Hand Maces' },
      Bow: { name: 'Bows' },
    },
    mods_by_base: {
      'Body Armours': {
        'str_armour,body_armour,default': {
          bases: [ARMOUR],
          mods: {
            prefix: {
              IncreasedLife: { IncreasedLife1: 1, IncreasedLife13: 80 },
            },
          },
        },
        'dex_armour,body_armour,default': {
          bases: [],
          mods: { prefix: { Evasion: { Evasion1: 1 } } },
        },
      },
      Rings: {
        'ring,default': {
          bases: [RING],
          mods: {
            suffix: { FireResistance: { FireResist8: 82 } },
            corrupted: { Vaal: { VaalRing1: 1 } },
          },
        },
      },
      'One Hand Maces': {
        [repoeSeeds.maceTagSet]: {
          bases: [MACE, MACE_2],
          mods: { prefix: { FireDamage: { AddedFireDamage1: 1 } } },
        },
      },
      Bows: {
        'bow,default': { bases: [BOW], mods: { prefix: { Bow: { Bow1: 1 } } } },
      },
    },
    mods: {
      IncreasedLife1: mod('prefix', 1, 'base_maximum_life'),
      IncreasedLife13: mod('prefix', 80, 'base_maximum_life'),
      FireResist8: mod('suffix', 82, 'base_fire_damage_resistance_%'),
      VaalRing1: mod('corrupted', 1, 'vaal_stat'),
      RingImplicitPhysicalDamage1: mod('unique', 1, 'ring_phys'),
      AddedFireDamage1: mod('prefix', 1, 'attack_minimum_added_fire_damage'),
      FireDamagePrefixOnWeapon8_: mod('prefix', 81, 'fire_damage_+%'),
      LifeRegeneration1: mod('suffix', 1, 'life_regen'),
      LifeLeech1: mod('suffix', 1, 'life_leech'),
      ReducedLocalAttributeRequirements1: mod('suffix', 24, 'attr_req'),
      Evasion1: mod('prefix', 1, 'evasion'),
      Bow1: mod('prefix', 1, 'bow_stat'),
    },
    stat_translations: [
      translation('base_maximum_life'),
      translation('evasion'),
      translation(repoeSeeds.repeatedTranslation),
      translation(
        'attack_minimum_added_fire_damage',
        'attack_maximum_added_fire_damage',
      ),
      translation(repoeSeeds.repeatedTranslation),
      {
        ...translation('fire_damage_+%'),
        English: [
          {
            condition: [{}],
            format: ['#'],
            index_handlers: [['per_minute_to_per_second']],
            string: '{0}',
          },
        ],
      },
    ],
    stat_value_handlers: {
      negate: { type: 'int', multiplier: -1 },
      per_minute_to_per_second: { type: 'int', divisor: 60 },
      divide_by_four: { type: 'int', divisor: 4 },
    },
    stats_by_file: {
      '{0} to maximum Life': {
        tokens: [{ type: 'number', index: 0, stat: 'base_maximum_life' }],
      },
      '{0} to Evasion': {
        tokens: [{ type: 'number', index: 0, stat: 'evasion' }],
      },
      'No stat here': { tokens: [{ type: 'literal', value: 'x' }] },
    },
    uniques: {
      '0': { name: 'Grip of Kulemak', visual_identity: { id: 'GripA' } },
      '1': { name: 'Astramentis', visual_identity: { id: 'Amulet15' } },
      '2': { name: 'Grip of Kulemak', visual_identity: { id: 'GripB' } },
      '3': { name: 'Andvarius', visual_identity: { id: 'FourUniqueRing29' } },
      '4': { name: 'Other', visual_identity: { id: 'Other1' } },
    },
    flavour: {
      FourUniqueRing29: 'Danger is the price of wealth.',
      Other1: 'Not kept.',
    },
    skill_gems: {
      GemActive1: { gem_type: 'active' },
      GemActive2: { gem_type: 'active' },
      GemSupport1: { gem_type: 'support' },
    },
    ascendancies: { Druid1: {}, Druid2: {} },
    augments: { Augment1: {}, Augment2: {}, Augment3: {} },
    keywords: { Keyword1: {}, Keyword2: {}, Keyword3: {}, Keyword4: {} },
    tag_details: {
      ring: { name: 'ring' },
      default: { name: 'default' },
      str_armour: { name: 'str_armour' },
      bow: { name: 'bow' },
    },
  }
}

function trimAll(source: Record<RepoeDataset, unknown>) {
  const trim = repoeTrims()
  const kept: Partial<Record<RepoeDataset, unknown>> = {}
  for (const dataset of repoeTrimOrder) {
    kept[dataset] = JSON.parse(
      trim[dataset](Buffer.from(JSON.stringify(source[dataset]))).toString(),
    ) as unknown
  }
  return kept as Record<RepoeDataset, unknown>
}

const keys = (value: unknown) => Object.keys(value as object)

function without(records: unknown, key: string): unknown {
  return Object.fromEntries(
    Object.entries(records as object).filter(([each]) => each !== key),
  )
}

describe('RePoE fixture trims', () => {
  test('trimming keeps the seeds and what they reference and drops the rest', () => {
    const kept = trimAll(syntheticExport())
    expect(keys(kept.base_items)).toEqual([ARMOUR, RING, MACE])
    expect(keys(kept.item_classes).sort()).toEqual([
      'Body Armour',
      'One Hand Mace',
      'Ring',
    ])
    expect(kept.mods_by_base).toEqual({
      'Body Armours': {
        'str_armour,body_armour,default': {
          bases: [ARMOUR],
          mods: {
            prefix: {
              IncreasedLife: { IncreasedLife1: 1, IncreasedLife13: 80 },
            },
          },
        },
      },
      Rings: {
        'ring,default': {
          bases: [RING],
          mods: {
            suffix: { FireResistance: { FireResist8: 82 } },
            corrupted: { Vaal: { VaalRing1: 1 } },
          },
        },
      },
      'One Hand Maces': {
        [repoeSeeds.maceTagSet]: {
          bases: [MACE, MACE_2],
          mods: { prefix: { FireDamage: { AddedFireDamage1: 1 } } },
        },
      },
    })
    expect(keys(kept.mods).sort()).toEqual([
      'AddedFireDamage1',
      'FireDamagePrefixOnWeapon8_',
      'FireResist8',
      'IncreasedLife1',
      'IncreasedLife13',
      'LifeLeech1',
      'LifeRegeneration1',
      'ReducedLocalAttributeRequirements1',
      'RingImplicitPhysicalDamage1',
      'VaalRing1',
    ])
    expect(
      (kept.stat_translations as { ids: string[] }[]).map(entry =>
        entry.ids.join(','),
      ),
    ).toEqual([
      'base_maximum_life',
      repoeSeeds.repeatedTranslation,
      'attack_minimum_added_fire_damage,attack_maximum_added_fire_damage',
      repoeSeeds.repeatedTranslation,
      'fire_damage_+%',
    ])
    expect(keys(kept.stat_value_handlers).sort()).toEqual([
      'negate',
      'per_minute_to_per_second',
    ])
    expect(keys(kept.stats_by_file)).toEqual(['{0} to maximum Life'])
    expect(keys(kept.uniques)).toEqual(['0', '1', '2', '3'])
    expect(kept.flavour).toEqual({
      FourUniqueRing29: 'Danger is the price of wealth.',
    })
    expect(keys(kept.skill_gems)).toEqual(['GemActive1', 'GemSupport1'])
    expect(keys(kept.ascendancies)).toEqual(['Druid1'])
    expect(keys(kept.augments)).toEqual(['Augment1', 'Augment2'])
    expect(keys(kept.keywords)).toEqual(['Keyword1', 'Keyword2', 'Keyword3'])
    expect(keys(kept.tag_details).sort()).toEqual([
      'default',
      'ring',
      'str_armour',
    ])
  })

  test('the repeated stat_translations pair is kept as two entries', () => {
    const kept = trimAll(syntheticExport())
    expect(
      (kept.stat_translations as { ids: string[] }[]).filter(
        entry => entry.ids.join(',') === repoeSeeds.repeatedTranslation,
      ),
    ).toHaveLength(2)
  })

  test('a missing seed base throws naming it', () => {
    const source = syntheticExport()
    source.base_items = without(source.base_items, RING)
    expect(() => trimAll(source)).toThrow(
      `repoe base_items: seed ${RING} is missing`,
    )
  })

  test('a missing seed mod throws naming it', () => {
    const source = syntheticExport()
    source.mods = without(source.mods, 'LifeLeech1')
    expect(() => trimAll(source)).toThrow(
      'repoe mods: seed LifeLeech1 is missing',
    )
  })

  test('a missing seed unique throws naming it', () => {
    const source = syntheticExport()
    source.uniques = without(source.uniques, '1')
    expect(() => trimAll(source)).toThrow(
      'repoe uniques: seed Astramentis is missing',
    )
  })

  test('a dataset that no longer matches its schema throws naming the dataset and its first 3 issues', () => {
    const source = syntheticExport()
    source.base_items = Object.fromEntries(
      Object.entries(source.base_items as object).map(([id, base]) => [
        id,
        { ...(base as object), item_class: 7 },
      ]),
    )
    let thrown: unknown
    try {
      trimAll(source)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).not.toBeInstanceOf(ZodError)
    const { message } = thrown as Error
    expect(message).toMatch(
      /^repoe base_items: the export no longer matches its schema \(.+\.item_class: .+; 2 more\)$/,
    )
    expect(message.split('.item_class:')).toHaveLength(4)
  })

  test('a stat_translations without the repeated pair throws', () => {
    const source = syntheticExport()
    source.stat_translations = (
      source.stat_translations as { ids: string[] }[]
    ).filter(entry => entry.ids[0] !== repoeSeeds.repeatedTranslation)
    expect(() => trimAll(source)).toThrow(
      `repoe stat_translations: seed ${repoeSeeds.repeatedTranslation} (repeated) is missing`,
    )
  })

  test('the record list has the index page and every dataset, one file each', () => {
    const entries = repoeRecordEntries()
    expect(entries.map(entry => entry.endpoint).sort()).toEqual(
      ['index', ...repoeDatasets].sort(),
    )
    expect(entries.map(entry => entry.file)).toContain('repoe/index.json')
    expect(entries.find(entry => entry.endpoint === 'index')?.trim).toBe(
      undefined,
    )
    expect(entries.filter(entry => entry.trim !== undefined)).toHaveLength(14)
  })
})

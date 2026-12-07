import { describe, expect, test } from 'vitest'
import {
  renderMod,
  stripMarkup,
  type ModStat,
  type StatTranslation,
  type StatValueHandler,
} from '../index.ts'

const IncreasedLife13 = {
  stats: [{ id: 'base_maximum_life', max: 214, min: 200 }],
  text: '+(200-214) to maximum Life',
}
const FireDamagePrefixOnWeapon8_ = {
  stats: [{ id: 'fire_damage_+%', max: 119, min: 105 }],
  text: '(105-119)% increased [Fire] Damage',
}
const AddedFireDamage1 = {
  stats: [
    { id: 'attack_minimum_added_fire_damage', max: 2, min: 1 },
    { id: 'attack_maximum_added_fire_damage', max: 3, min: 3 },
  ],
  text: 'Adds (1-2) to 3 [Fire] damage to [Attack|Attacks]',
}
const LifeRegeneration1 = {
  stats: [{ id: 'base_life_regeneration_rate_per_minute', max: 120, min: 60 }],
  text: '(1-2) Life Regeneration per second',
}
const LifeLeech1 = {
  stats: [
    {
      id: 'base_life_leech_from_physical_attack_damage_permyriad',
      max: 590,
      min: 500,
    },
  ],
  text: '[LifeLeech|Leech] (5-5.9)% of [Physical] [Attack] Damage as Life',
}
const ReducedLocalAttributeRequirements1 = {
  stats: [{ id: 'local_attribute_requirements_+%', max: -15, min: -15 }],
  text: '15% reduced [Attributes|Attribute] Requirements',
}
const LocalIncreasedPhysicalDamagePercent1 = {
  stats: [{ id: 'local_physical_damage_+%', max: 49, min: 40 }],
  text: '(40-49)% increased [Physical] Damage',
}
const LocalBaseArmourAndEvasionRating1 = {
  stats: [
    { id: 'local_base_physical_damage_reduction_rating', max: 16, min: 9 },
    { id: 'local_base_evasion_rating', max: 10, min: 6 },
  ],
  text: '+(9-16) to [Armour|Armour]\n+(6-10) to [Evasion] Rating',
}

const base_maximum_life: StatTranslation = {
  English: [
    {
      condition: [{}],
      format: ['+#'],
      index_handlers: [[]],
      string: '{0} to maximum Life',
    },
  ],
  ids: ['base_maximum_life'],
}
const fire_damage_percent: StatTranslation = {
  English: [
    {
      condition: [{ min: 1 }],
      format: ['#'],
      index_handlers: [[]],
      string: '{0}% increased [Fire] Damage',
    },
    {
      condition: [{ max: -1 }],
      format: ['#'],
      index_handlers: [['negate']],
      string: '{0}% reduced [Fire] Damage',
    },
  ],
  ids: ['fire_damage_+%'],
}
const attack_added_fire_damage: StatTranslation = {
  English: [
    {
      condition: [{}, {}],
      format: ['#', '#'],
      index_handlers: [[], []],
      string: 'Adds {0} to {1} [Fire] damage to [Attack|Attacks]',
    },
  ],
  ids: ['attack_minimum_added_fire_damage', 'attack_maximum_added_fire_damage'],
}
const base_life_regeneration_rate_per_minute: StatTranslation = {
  English: [
    {
      condition: [{}],
      format: ['#'],
      index_handlers: [['per_minute_to_per_second']],
      string: '{0} Life Regeneration per second',
    },
  ],
  ids: ['base_life_regeneration_rate_per_minute'],
}
const base_life_leech_from_physical_attack_damage_permyriad: StatTranslation = {
  English: [
    {
      condition: [{ min: 1 }],
      format: ['#'],
      index_handlers: [['divide_by_one_hundred']],
      string: '[LifeLeech|Leech] {0}% of [Physical] [Attack] Damage as Life',
    },
  ],
  ids: ['base_life_leech_from_physical_attack_damage_permyriad'],
}
const local_attribute_requirements_percent: StatTranslation = {
  English: [
    {
      condition: [{ min: 1 }],
      format: ['#'],
      index_handlers: [[]],
      string: '{0}% increased [Attributes|Attribute] Requirements',
    },
    {
      condition: [{ max: -1 }],
      format: ['#'],
      index_handlers: [['negate']],
      string: '{0}% reduced [Attributes|Attribute] Requirements',
    },
  ],
  ids: ['local_attribute_requirements_+%'],
}
const local_physical_damage_percent: StatTranslation = {
  English: [
    {
      condition: [{}, { min: 1 }],
      format: ['ignore', 'ignore'],
      index_handlers: [[], []],
      string: 'No [Physical] Damage',
    },
    {
      condition: [{}, { max: -1 }],
      format: ['ignore', 'ignore'],
      index_handlers: [[], []],
      string: 'No [Physical] Damage',
    },
    {
      condition: [{ max: -100 }, {}],
      format: ['ignore', 'ignore'],
      index_handlers: [[], []],
      string: 'No [Physical] Damage',
    },
    {
      condition: [{ min: 1 }, { min: 0, max: 0 }],
      format: ['#', 'ignore'],
      index_handlers: [[], []],
      string: '{0}% increased [Physical] Damage',
    },
    {
      condition: [
        { min: -99, max: -1 },
        { min: 0, max: 0 },
      ],
      format: ['#', 'ignore'],
      index_handlers: [['negate'], []],
      string: '{0}% reduced [Physical] Damage',
    },
  ],
  ids: ['local_physical_damage_+%', 'local_weapon_no_physical_damage'],
}
const local_base_physical_damage_reduction_rating: StatTranslation = {
  English: [
    {
      condition: [{}],
      format: ['+#'],
      index_handlers: [[]],
      string: '{0} to [Armour|Armour]',
    },
  ],
  ids: ['local_base_physical_damage_reduction_rating'],
}
const local_base_evasion_rating: StatTranslation = {
  English: [
    {
      condition: [{}],
      format: ['+#'],
      index_handlers: [[]],
      string: '{0} to [Evasion] Rating',
    },
  ],
  ids: ['local_base_evasion_rating'],
}

const translations: StatTranslation[] = [
  base_maximum_life,
  fire_damage_percent,
  attack_added_fire_damage,
  base_life_regeneration_rate_per_minute,
  base_life_leech_from_physical_attack_damage_permyriad,
  local_attribute_requirements_percent,
  local_physical_damage_percent,
  local_base_physical_damage_reduction_rating,
  local_base_evasion_rating,
]

const handlers: Record<string, StatValueHandler> = {
  negate: { multiplier: -1.0, type: 'int' },
  per_minute_to_per_second: { divisor: 60.0, precision: 1, type: 'int' },
  divide_by_one_hundred: { divisor: 100.0, type: 'int' },
  canonical_stat: { type: 'noop' },
  passive_hash: { type: 'relational' },
  one_decimal_fixed: { precision: 1, fixed: true, type: 'int' },
}

function render(stats: ModStat[]) {
  return renderMod(stats, translations, handlers)
}

describe('renderMod', () => {
  test.each([
    ['IncreasedLife13', IncreasedLife13],
    ['FireDamagePrefixOnWeapon8_', FireDamagePrefixOnWeapon8_],
    ['AddedFireDamage1', AddedFireDamage1],
    ['LifeRegeneration1', LifeRegeneration1],
    ['LifeLeech1', LifeLeech1],
    ['ReducedLocalAttributeRequirements1', ReducedLocalAttributeRequirements1],
    [
      'LocalIncreasedPhysicalDamagePercent1',
      LocalIncreasedPhysicalDamagePercent1,
    ],
    ['LocalBaseArmourAndEvasionRating1', LocalBaseArmourAndEvasionRating1],
  ])('%s renders RePoE’s own text', (_name, mod) => {
    expect(render(mod.stats)).toEqual({ text: mod.text, missing: [] })
  })

  test('IncreasedLife13 renders +(200-214) to maximum Life', () => {
    expect(render(IncreasedLife13.stats).text).toBe(
      '+(200-214) to maximum Life',
    )
  })

  test('a negative range keeps its order after negate', () => {
    expect(render([{ id: 'fire_damage_+%', min: -40, max: -36 }]).text).toBe(
      '(40-36)% reduced [Fire] Damage',
    )
  })

  test('an id the mod lacks counts as 0 when picking the variant', () => {
    expect(render(LocalIncreasedPhysicalDamagePercent1.stats).text).toBe(
      '(40-49)% increased [Physical] Damage',
    )
  })

  test('a stat with no translation is left out and named', () => {
    expect(
      render([
        { id: 'no_such_stat', min: 1, max: 2 },
        ...IncreasedLife13.stats,
      ]),
    ).toEqual({
      text: '+(200-214) to maximum Life',
      missing: ['stat no_such_stat'],
    })
  })

  test('a relational handler keeps the value and is named', () => {
    const passive: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [['passive_hash']],
          string: 'Allocates {0}',
        },
      ],
      ids: ['passive_stat'],
    }
    expect(
      renderMod([{ id: 'passive_stat', min: 7, max: 7 }], [passive], handlers),
    ).toEqual({ text: 'Allocates 7', missing: ['handler passive_hash'] })
  })

  test('a handler the table lacks keeps the value and is named', () => {
    const odd: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [['not_defined']],
          string: '{0} odd',
        },
      ],
      ids: ['odd_stat'],
    }
    expect(
      renderMod([{ id: 'odd_stat', min: 3, max: 4 }], [odd], handlers),
    ).toEqual({ text: '(3-4) odd', missing: ['handler not_defined'] })
  })

  test('a noop handler leaves the value as it is', () => {
    const canonical: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [['canonical_stat']],
          string: '{0} canonical',
        },
      ],
      ids: ['canonical'],
    }
    expect(
      renderMod([{ id: 'canonical', min: 5, max: 5 }], [canonical], handlers),
    ).toEqual({ text: '5 canonical', missing: [] })
  })

  test('two stats in two entries give two lines in stat order', () => {
    expect(
      render([
        { id: 'local_base_evasion_rating', min: 6, max: 10 },
        { id: 'local_base_physical_damage_reduction_rating', min: 9, max: 16 },
      ]).text,
    ).toBe('+(6-10) to [Evasion] Rating\n+(9-16) to [Armour|Armour]')
  })

  test('+# on a negative value has no plus', () => {
    expect(render([{ id: 'base_maximum_life', min: -5, max: -5 }]).text).toBe(
      '-5 to maximum Life',
    )
    expect(render([{ id: 'base_maximum_life', min: -5, max: 3 }]).text).toBe(
      '(-5-3) to maximum Life',
    )
  })

  test('no variant accepting the values leaves the line out and names it', () => {
    expect(render([{ id: 'fire_damage_+%', min: 0, max: 0 }])).toEqual({
      text: '',
      missing: ['variant fire_damage_+%'],
    })
  })

  test('a fixed precision keeps its trailing zeros', () => {
    const fixed: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [['one_decimal_fixed']],
          string: '{0} seconds',
        },
      ],
      ids: ['fixed_stat'],
    }
    expect(
      renderMod([{ id: 'fixed_stat', min: 2, max: 2 }], [fixed], handlers).text,
    ).toBe('2.0 seconds')
  })

  test('without a precision a fraction gets at most two decimals', () => {
    expect(
      render([
        {
          id: 'base_life_leech_from_physical_attack_damage_permyriad',
          min: 333,
          max: 333,
        },
      ]).text,
    ).toBe('[LifeLeech|Leech] 3.33% of [Physical] [Attack] Damage as Life')
  })

  test('an id in two entries uses the entry with the first key', () => {
    const later: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [[]],
          string: 'later {0}',
        },
      ],
      ids: ['shared_stat', 'zeta'],
    }
    const first: StatTranslation = {
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [[]],
          string: 'first {0}',
        },
      ],
      ids: ['shared_stat'],
    }
    expect(
      renderMod(
        [{ id: 'shared_stat', min: 1, max: 1 }],
        [later, first],
        handlers,
      ).text,
    ).toBe('first 1')
  })
})

describe('stripMarkup', () => {
  test('keeps the display text, or the key when there is none', () => {
    expect(
      stripMarkup('Adds (1-2) to 3 [Fire] damage to [Attack|Attacks]'),
    ).toBe('Adds (1-2) to 3 Fire damage to Attacks')
  })

  test('leaves text without markup alone', () => {
    expect(stripMarkup('+(200-214) to maximum Life')).toBe(
      '+(200-214) to maximum Life',
    )
  })
})

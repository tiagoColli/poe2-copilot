import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  bridgeTemplate,
  buildStatBridge,
  modValueFit,
  type BridgeModStat,
  type BridgeTradeStat,
  type BridgeTranslation,
  type ModStat,
  type StatBridgeInput,
  type StatBridgeRow,
  type StatTranslation,
  type StatValueHandler,
} from '../index.ts'

type CaseMod = { domain: string; stats: ModStat[] }

type Cases = {
  translations: {
    statIds: string
    data: StatTranslation & { trade_stats?: { id: string; text: string }[] }
  }[]
  tradeStats: BridgeTradeStat[]
  handlers: Record<string, StatValueHandler>
  mods: Record<string, CaseMod>
}

const cases = JSON.parse(
  readFileSync(
    new URL('./fixtures/stat-bridge-cases.json', import.meta.url),
    'utf8',
  ),
) as Cases

function translations(): BridgeTranslation[] {
  return cases.translations.map(({ statIds, data }) => ({
    statIds,
    ids: data.ids,
    English: data.English,
    tradeStats: data.trade_stats ?? [],
  }))
}

function modStats(): BridgeModStat[] {
  const seen = new Map<string, BridgeModStat>()
  for (const mod of Object.values(cases.mods)) {
    for (const stat of mod.stats) {
      seen.set(`${stat.id}|${mod.domain}`, {
        statId: stat.id,
        domain: mod.domain,
      })
    }
  }
  return [...seen.values()]
}

function realInput(): StatBridgeInput {
  return {
    translations: translations(),
    tradeStats: cases.tradeStats,
    modStats: modStats(),
  }
}

function rowsFor(rows: StatBridgeRow[], tradeStatId: string): StatBridgeRow[] {
  return rows.filter(row => row.tradeStatId === tradeStatId)
}

function links(rows: StatBridgeRow[], tradeStatId: string) {
  return rowsFor(rows, tradeStatId).map(row => [row.repoeStatIds, row.method])
}

function translation(statIds: string): BridgeTranslation {
  const found = translations().find(each => each.statIds === statIds)
  if (found === undefined) throw new Error(`no case row ${statIds}`)
  return found
}

function mod(id: string): CaseMod {
  const found = cases.mods[id]
  if (found === undefined) throw new Error(`no case mod ${id}`)
  return found
}

const bridge = buildStatBridge(realInput())

describe('bridgeTemplate', () => {
  test('shows markup as its display text and each value as #', () => {
    expect(
      bridgeTemplate('[LifeLeech|Leech] {0}% of [Physical] [Attack] Damage'),
    ).toBe('Leech #% of Physical Attack Damage')
    expect(bridgeTemplate('Adds {0} to {1} [Physical|Physical] Damage')).toBe(
      'Adds # to # Physical Damage',
    )
  })
})

describe('buildStatBridge on real 0.5.5 cases', () => {
  test('listed: base_maximum_life links to every trade id RePoE lists, one row per group', () => {
    const listed = translation('base_maximum_life').tradeStats.map(
      each => each.id,
    )
    const rows = bridge.rows.filter(
      row => row.repoeStatIds === 'base_maximum_life',
    )
    expect(rows.map(row => row.tradeStatId).sort()).toEqual([...listed].sort())
    expect(new Set(rows.map(row => row.tradeGroup))).toEqual(
      new Set([
        'crafted',
        'desecrated',
        'enchant',
        'explicit',
        'fractured',
        'implicit',
        'rune',
      ]),
    )
    for (const row of rows) {
      expect(row).toMatchObject({
        method: 'listed',
        reason: null,
        repoeText: '# to maximum Life',
      })
      expect(row.tradeGroup).toBe(row.tradeStatId?.split('.')[0])
    }
  })

  test('several ids, one text: # to Spirit links each id to the three rows RePoE lists', () => {
    for (const id of ['explicit.stat_3981240776', 'explicit.stat_2704225257']) {
      expect(links(bridge.rows, id)).toEqual([
        ['base_spirit', 'listed'],
        ['base_spirit_from_equipment', 'listed'],
        ['local_spirit', 'listed'],
      ])
    }
  })

  test('several ids, one text: Map contains an additional Shrine links each id to its own row', () => {
    expect(links(bridge.rows, 'explicit.stat_1468737867')).toEqual([
      ['map_num_extra_shrines', 'listed'],
      ['memory_line_number_of_shrines', 'listed'],
    ])
    expect(links(bridge.rows, 'explicit.stat_3042527515')).toEqual([
      ['maps_with_powerful_bosses_additional_shrine_+', 'listed'],
    ])
  })

  test('several ids, one text, none listed: Herald of Blood ids stay unmatched', () => {
    for (const id of [
      'explicit.stat_448592698|199',
      'explicit.stat_448592698|186',
    ]) {
      expect(rowsFor(bridge.rows, id)).toEqual([
        {
          tradeStatId: id,
          tradeGroup: 'explicit',
          repoeStatIds: null,
          method: null,
          reason: 'no-match',
          tradeTexts: ['+# to Level of all Herald of Blood Skills'],
          repoeText: null,
        },
      ])
    }
  })

  test('an id with two texts keeps both, sorted', () => {
    const rows = rowsFor(bridge.rows, 'explicit.stat_57434274')
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.tradeTexts).toEqual([
        '#% increased Experience gain',
        '#% increased Experience gain in Map',
      ])
    }
  })

  test('hash: sanctum.stat_3376488707 links through explicit.stat_3376488707', () => {
    expect(links(bridge.rows, 'sanctum.stat_3376488707')).toEqual([
      ['map_additional_player_maximum_resistances_%', 'hash'],
    ])
  })

  test('hash keeps the option: stat_3831171903|9 never links Pain Attunement', () => {
    const input = realInput()
    const without = {
      ...input,
      translations: input.translations.map(each =>
        each.statIds === 'keystone_pain_attunement'
          ? {
              ...each,
              tradeStats: each.tradeStats.filter(
                link => !link.id.includes('|'),
              ),
            }
          : each,
      ),
    }
    const { rows } = buildStatBridge(without)
    expect(links(rows, 'explicit.stat_3831171903|9')).toEqual([
      ['keystone_eldritch_battery', 'listed'],
    ])
    expect(rowsFor(rows, 'explicit.stat_3831171903|7')).toMatchObject([
      { repoeStatIds: null, reason: 'ambiguous-text' },
    ])
  })

  test('text: explicit.stat_2333085568 links to local_all_attributes_-_per_level', () => {
    expect(links(bridge.rows, 'explicit.stat_2333085568')).toEqual([
      ['local_all_attributes_-_per_level', 'text'],
    ])
  })

  test('a listed link wins over a text match', () => {
    const input = realInput()
    const extra: BridgeTranslation = {
      statIds: 'copy_of_base_maximum_life',
      ids: ['copy_of_base_maximum_life'],
      English: translation('base_maximum_life').English,
      tradeStats: [],
    }
    const { rows } = buildStatBridge({
      ...input,
      translations: [...input.translations, extra],
    })
    expect(links(rows, 'explicit.stat_3299347043')).toEqual([
      ['base_maximum_life', 'listed'],
    ])
  })

  test('every link comes from the inputs: removing a translation’s trade_stats removes its listed links', () => {
    const input = realInput()
    const { rows } = buildStatBridge({
      ...input,
      translations: input.translations.map(each =>
        each.statIds === 'base_maximum_life'
          ? { ...each, tradeStats: [] }
          : each,
      ),
    })
    expect(
      rows.filter(
        row =>
          row.repoeStatIds === 'base_maximum_life' && row.method === 'listed',
      ),
    ).toEqual([])
    expect(rowsFor(rows, 'explicit.stat_3299347043')).toMatchObject([
      { repoeStatIds: 'base_maximum_life', method: 'text' },
    ])
  })

  test('Bonded and (Local) rune texts are unmatched with their text, never stripped', () => {
    expect(rowsFor(bridge.rows, 'rune.stat_2926029365')).toEqual([
      {
        tradeStatId: 'rune.stat_2926029365',
        tradeGroup: 'rune',
        repoeStatIds: null,
        method: null,
        reason: 'no-match',
        tradeTexts: ['Bonded: # to maximum Mana'],
        repoeText: null,
      },
    ])
    const local = bridge.rows.filter(row =>
      row.tradeTexts?.includes('# to Armour (Local)'),
    )
    expect(local).toMatchObject([{ method: null, reason: 'no-match' }])
  })

  test('a template shared by two rows is unmatched as ambiguous-text', () => {
    const input = realInput()
    const twin: BridgeTranslation = {
      statIds: 'twin_all_attributes_per_level',
      ids: ['twin_all_attributes_per_level'],
      English: translation('local_all_attributes_-_per_level').English,
      tradeStats: [],
    }
    const { rows } = buildStatBridge({
      ...input,
      translations: [...input.translations, twin],
    })
    expect(rowsFor(rows, 'explicit.stat_2333085568')).toMatchObject([
      { repoeStatIds: null, method: null, reason: 'ambiguous-text' },
    ])
  })

  test('a text held by two ids of one group is ambiguous for both', () => {
    const input = realInput()
    const { rows } = buildStatBridge({
      ...input,
      tradeStats: [
        ...input.tradeStats,
        {
          statId: 'explicit.stat_1',
          text: '# to all Attributes per Level',
          group: 'explicit',
        },
      ],
    })
    for (const id of ['explicit.stat_1', 'explicit.stat_2333085568']) {
      expect(rowsFor(rows, id)).toMatchObject([
        { repoeStatIds: null, reason: 'ambiguous-text' },
      ])
    }
  })

  test('an unlisted id sharing its text with a listed id of its group is ambiguous', () => {
    const input = realInput()
    const { rows } = buildStatBridge({
      ...input,
      tradeStats: [
        ...input.tradeStats,
        {
          statId: 'explicit.stat_2',
          text: '# to maximum Life',
          group: 'explicit',
        },
      ],
    })
    expect(rowsFor(rows, 'explicit.stat_2')).toMatchObject([
      { repoeStatIds: null, reason: 'ambiguous-text' },
    ])
    expect(links(rows, 'explicit.stat_3299347043')).toEqual([
      ['base_maximum_life', 'listed'],
    ])
  })

  test('an id whose two texts fit two different rows is ambiguous', () => {
    const input = realInput()
    const { rows } = buildStatBridge({
      ...input,
      tradeStats: [
        ...input.tradeStats,
        {
          statId: 'explicit.stat_3',
          text: '#% increased Trap Damage',
          group: 'explicit',
        },
        {
          statId: 'explicit.stat_3',
          text: '# to all Attributes per Level',
          group: 'explicit',
        },
      ].filter(stat => stat.statId !== 'explicit.stat_2333085568'),
    })
    expect(rowsFor(rows, 'explicit.stat_3')).toMatchObject([
      { repoeStatIds: null, reason: 'ambiguous-text' },
    ])
  })

  test('a RePoE stat used by a mod with no trade id is listed unmatched with its template', () => {
    expect(
      bridge.rows.filter(row => row.repoeStatIds === 'trap_damage_+%'),
    ).toEqual([
      {
        tradeStatId: null,
        tradeGroup: null,
        repoeStatIds: 'trap_damage_+%',
        method: null,
        reason: 'no-match',
        tradeTexts: null,
        repoeText: '#% increased Trap Damage',
      },
    ])
  })

  test('a mod stat with no translation row is counted, not listed', () => {
    expect(
      bridge.rows.some(row => row.repoeStatIds?.includes('demigods_duty')),
    ).toBe(false)
    expect(bridge.report.repoe.withoutText).toBe(1)
  })

  test('the report counts ids, matched and each method per trade group, and RePoE rows per domain', () => {
    const ids = new Map<string, string>()
    for (const stat of cases.tradeStats) ids.set(stat.statId, stat.group)
    for (const [group, counts] of Object.entries(bridge.report.trade)) {
      const inGroup = [...ids].filter(([, g]) => g === group).map(([id]) => id)
      const linked = inGroup.filter(id =>
        bridge.rows.some(row => row.tradeStatId === id && row.method !== null),
      )
      expect(counts, group).toEqual({
        ids: inGroup.length,
        matched: linked.length,
        unmatched: inGroup.length - linked.length,
        listed: linked.filter(id =>
          bridge.rows.some(r => r.tradeStatId === id && r.method === 'listed'),
        ).length,
        hash: linked.filter(id =>
          bridge.rows.some(r => r.tradeStatId === id && r.method === 'hash'),
        ).length,
        text: linked.filter(id =>
          bridge.rows.some(r => r.tradeStatId === id && r.method === 'text'),
        ).length,
        rate: linked.length / inGroup.length,
      })
    }
    expect(bridge.report.trade['sanctum']).toMatchObject({
      unmatched: 0,
      hash: 1,
      text: 0,
    })
    expect(bridge.report.trade['pseudo']).toMatchObject({
      matched: 0,
      unmatched: 1,
      rate: 0,
    })
    expect(bridge.report.repoe).toEqual({
      rows: 6,
      matched: 5,
      unmatched: 1,
      withoutText: 1,
      byDomain: { item: { rows: 6, matched: 5 } },
    })
  })

  test('the same input in any order gives the same rows and report', () => {
    const input = realInput()
    const shuffled = buildStatBridge({
      translations: [...input.translations].reverse(),
      tradeStats: [...input.tradeStats].reverse(),
      modStats: [...input.modStats].reverse(),
    })
    expect(shuffled).toEqual(bridge)
  })

  test('with no trade stats every RePoE row is unmatched', () => {
    const { rows, report } = buildStatBridge({ ...realInput(), tradeStats: [] })
    expect(report.trade).toEqual({})
    expect(rows.every(row => row.tradeStatId === null)).toBe(true)
    expect(rows).toHaveLength(report.repoe.rows)
  })
})

describe('modValueFit', () => {
  const life = translation('base_maximum_life')
  const fit = (
    statIds: string,
    modId: string,
    tradeTexts: string[],
    values: number[],
  ) =>
    modValueFit({
      translation: translation(statIds),
      tradeTexts,
      modStats: mod(modId).stats,
      values,
      handlers: cases.handlers,
    })

  test('a life value fits only the tiers whose range holds it', () => {
    const fitting = Object.keys(cases.mods)
      .filter(id => id.startsWith('IncreasedLife'))
      .filter(
        id =>
          modValueFit({
            translation: life,
            tradeTexts: ['# to maximum Life'],
            modStats: mod(id).stats,
            values: [100],
            handlers: cases.handlers,
          }).fit,
      )
    expect(fitting).toHaveLength(1)
    const [only] = fitting
    const stat = mod(only ?? '').stats[0]
    expect(stat?.min).toBeLessThanOrEqual(100)
    expect(stat?.max).toBeGreaterThanOrEqual(100)
    expect(
      fit('base_maximum_life', 'IncreasedLife1', ['# to maximum Life'], [500]),
    ).toMatchObject({ fit: false })
  })

  test('touching ranges: a value on the shared edge fits both tiers', () => {
    const physical =
      'local_minimum_added_physical_damage,local_maximum_added_physical_damage'
    const text = ['Adds # to # Physical Damage']
    const two = fit(physical, 'LocalAddedPhysicalDamage2', text, [6])
    const three = fit(physical, 'LocalAddedPhysicalDamage3', text, [6])
    expect(two.fit).toBe(true)
    expect(three.fit).toBe(true)
  })

  test('Adds # to #: both values checked against min and max stats', () => {
    const physical =
      'local_minimum_added_physical_damage,local_maximum_added_physical_damage'
    const text = ['Adds # to # Physical Damage']
    const result = fit(physical, 'LocalAddedPhysicalDamage2', text, [5, 9])
    expect(result).toEqual({
      fit: true,
      ranges: [
        { statId: 'local_minimum_added_physical_damage', min: 4, max: 6 },
        { statId: 'local_maximum_added_physical_damage', min: 7, max: 11 },
      ],
    })
    expect(fit(physical, 'LocalAddedPhysicalDamage2', text, [5, 20]).fit).toBe(
      false,
    )
  })

  test('one value for a two-value text checks only the first', () => {
    const physical =
      'local_minimum_added_physical_damage,local_maximum_added_physical_damage'
    expect(
      fit(
        physical,
        'LocalAddedPhysicalDamage2',
        ['Adds # to # Physical Damage'],
        [5],
      ).fit,
    ).toBe(true)
  })

  test('a negative value fits the reduced mod through the increased template', () => {
    const text = ['#% increased Attribute Requirements']
    expect(
      fit(
        'local_attribute_requirements_+%',
        'ReducedLocalAttributeRequirements1',
        text,
        [-15],
      ),
    ).toEqual({
      fit: true,
      ranges: [
        { statId: 'local_attribute_requirements_+%', min: -15, max: -15 },
      ],
    })
    expect(
      fit(
        'local_attribute_requirements_+%',
        'ReducedLocalAttributeRequirements1',
        text,
        [15],
      ).fit,
    ).toBe(false)
  })

  test('a divide_by_one_hundred stat compares in displayed units', () => {
    const leech = 'base_life_leech_from_physical_attack_damage_permyriad'
    const text = ['Leech #% of Physical Attack Damage as Life']
    expect(fit(leech, 'LifeLeech1', text, [5.5])).toEqual({
      fit: true,
      ranges: [{ statId: leech, min: 5, max: 5.9 }],
    })
    expect(fit(leech, 'LifeLeech1', text, [550]).fit).toBe(false)
  })

  test('the variant is the one whose template equals the trade text, not the first', () => {
    const requirements = translation('local_attribute_requirements_+%')
    const reducedFirst = {
      ...requirements,
      English: [...requirements.English].reverse(),
    }
    const reduced = modValueFit({
      translation: reducedFirst,
      tradeTexts: ['#% increased Attribute Requirements'],
      modStats: [{ id: 'local_attribute_requirements_+%', min: -20, max: -10 }],
      values: [-15],
      handlers: cases.handlers,
    })
    expect(reduced).toEqual({
      fit: true,
      ranges: [
        { statId: 'local_attribute_requirements_+%', min: -20, max: -10 },
      ],
    })
    expect(
      modValueFit({
        translation: requirements,
        tradeTexts: ['#% reduced Attribute Requirements'],
        modStats: [
          { id: 'local_attribute_requirements_+%', min: -20, max: -10 },
        ],
        values: [15],
        handlers: cases.handlers,
      }),
    ).toEqual({
      fit: true,
      ranges: [{ statId: 'local_attribute_requirements_+%', min: 10, max: 20 }],
    })
  })

  test('placeholders follow the variant string, not the order of the stat ids', () => {
    const swapped: StatTranslation = {
      ids: ['damage_maximum', 'damage_minimum'],
      English: [
        {
          condition: [{}, {}],
          format: ['#', '#'],
          index_handlers: [[], []],
          string: 'Adds {1} to {0} Damage',
        },
      ],
    }
    const stats = [
      { id: 'damage_minimum', min: 1, max: 2 },
      { id: 'damage_maximum', min: 10, max: 12 },
    ]
    const result = modValueFit({
      translation: swapped,
      tradeTexts: ['Adds # to # Damage'],
      modStats: stats,
      values: [2, 11],
      handlers: {},
    })
    expect(result).toEqual({
      fit: true,
      ranges: [
        { statId: 'damage_minimum', min: 1, max: 2 },
        { statId: 'damage_maximum', min: 10, max: 12 },
      ],
    })
  })

  test('a handler with a precision compares with the range as the game shows it', () => {
    const regen: StatTranslation = {
      ids: ['regen_per_minute'],
      English: [
        {
          condition: [{}],
          format: ['#'],
          index_handlers: [['per_minute_one_decimal']],
          string: '{0} Regeneration per second',
        },
      ],
    }
    const handlers = {
      per_minute_one_decimal: { type: 'int', divisor: 60, precision: 1 },
    }
    const fitOf = (value: number) =>
      modValueFit({
        translation: regen,
        tradeTexts: ['# Regeneration per second'],
        modStats: [{ id: 'regen_per_minute', min: 92, max: 94 }],
        values: [value],
        handlers,
      })
    expect(fitOf(1.5)).toEqual({
      fit: true,
      ranges: [{ statId: 'regen_per_minute', min: 1.5, max: 1.6 }],
    })
    expect(fitOf(1.6).fit).toBe(true)
    expect(fitOf(1.7).fit).toBe(false)
  })

  test('a value that is not a finite number is not checked', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        fit(
          'base_maximum_life',
          'IncreasedLife1',
          ['# to maximum Life'],
          [value],
        ),
      ).toEqual({
        fit: null,
        ranges: [{ statId: 'base_maximum_life', min: 10, max: 19 }],
      })
    }
  })

  test('no variant equals the trade text: fit is null', () => {
    expect(
      fit(
        'base_maximum_life',
        'IncreasedLife1',
        ['Bonded: # to maximum Life'],
        [12],
      ),
    ).toEqual({ fit: null, ranges: [] })
  })

  test('an unknown handler: fit is null', () => {
    expect(
      modValueFit({
        translation: translation(
          'base_life_leech_from_physical_attack_damage_permyriad',
        ),
        tradeTexts: ['Leech #% of Physical Attack Damage as Life'],
        modStats: mod('LifeLeech1').stats,
        values: [5.5],
        handlers: {},
      }),
    ).toEqual({ fit: null, ranges: [] })
  })

  test('no value given: fit is null and ranges are still shown', () => {
    expect(
      fit('base_maximum_life', 'IncreasedLife1', ['# to maximum Life'], []),
    ).toEqual({
      fit: null,
      ranges: [{ statId: 'base_maximum_life', min: 10, max: 19 }],
    })
  })
})

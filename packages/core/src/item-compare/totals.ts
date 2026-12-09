import type { ParsedItem } from '../item-text/types.ts'
import { totalMods } from './mods.ts'
import { itemPropertyValues } from './properties.ts'
import { round2 } from './round.ts'
import type {
  DamageRange,
  ItemTotals,
  ModTotal,
  PropertyValue,
} from './types.ts'

type TotalName =
  'elementalResistance' | 'chaosResistance' | 'life' | 'mana' | 'energyShield'

export interface TotalKey {
  readonly key: string
  readonly counts: readonly {
    readonly total: TotalName
    readonly times: number
  }[]
}

const ELEMENTS = ['Fire', 'Cold', 'Lightning'] as const
const RESISTANCE_NAMES = [...ELEMENTS, 'Chaos'] as const

function resistanceCounts(name: string): TotalKey['counts'] {
  return [
    {
      total: name === 'Chaos' ? 'chaosResistance' : 'elementalResistance',
      times: 1,
    },
  ]
}

const pairKeys: TotalKey[] = RESISTANCE_NAMES.flatMap(first =>
  RESISTANCE_NAMES.filter(second => second !== first).map(second => ({
    key: `#% to ${first} and ${second} Resistances`,
    counts: [...resistanceCounts(first), ...resistanceCounts(second)],
  })),
)

export const TOTAL_KEYS: readonly TotalKey[] = [
  ...RESISTANCE_NAMES.map(name => ({
    key: `#% to ${name} Resistance`,
    counts: resistanceCounts(name),
  })),
  {
    key: '#% to all Elemental Resistances',
    counts: [{ total: 'elementalResistance', times: 3 }],
  },
  ...pairKeys,
  { key: '# to maximum Life', counts: [{ total: 'life', times: 1 }] },
  { key: '# to maximum Mana', counts: [{ total: 'mana', times: 1 }] },
  {
    key: '# to maximum Energy Shield',
    counts: [{ total: 'energyShield', times: 1 }],
  },
]

const ELEMENT_TAGS = ['fire', 'cold', 'lightning']

function range(row: PropertyValue | undefined): DamageRange | undefined {
  return typeof row?.value === 'object' && row.value !== null
    ? row.value
    : undefined
}

function numberOf(row: PropertyValue | undefined): number | null {
  return typeof row?.value === 'number' ? row.value : null
}

function dpsOf(rows: readonly PropertyValue[]): ItemTotals['dps'] {
  const aps = numberOf(rows.find(row => row.key === 'Attacks per Second'))
  if (aps === null) return null
  const physical =
    range(rows.find(row => row.key === 'Physical Damage'))?.average ?? 0
  const elemental = rows
    .filter(row => ELEMENT_TAGS.includes(row.key))
    .reduce((sum, row) => sum + (range(row)?.average ?? 0), 0)
  return {
    physical: round2(physical * aps),
    elemental: round2(elemental * aps),
  }
}

export function itemTotals(item: ParsedItem): ItemTotals {
  const sums: Record<TotalName, number> = {
    elementalResistance: 0,
    chaosResistance: 0,
    life: 0,
    mana: 0,
    energyShield: 0,
  }
  const byKey = new Map<string, ModTotal>(
    totalMods(item).totals.map(total => [total.key, total]),
  )
  for (const { key, counts } of TOTAL_KEYS) {
    const value = byKey.get(key)?.values[0]
    if (value === undefined) continue
    for (const { total, times } of counts) sums[total] += value * times
  }
  const rows = itemPropertyValues(item)
  return {
    dps: dpsOf(rows),
    resistance: {
      elemental: round2(sums.elementalResistance),
      chaos: round2(sums.chaosResistance),
    },
    life: round2(sums.life),
    mana: round2(sums.mana),
    energyShield: {
      fromMods: round2(sums.energyShield),
      property: numberOf(rows.find(row => row.key === 'Energy Shield')),
    },
  }
}

import type { ModSource, Rarity } from '../item-text/types.ts'

export interface DamageRange {
  readonly min: number
  readonly max: number
  readonly average: number
}

export interface ModPart {
  readonly source: ModSource
  readonly text: string
  readonly template: string
  readonly values: readonly number[]
  readonly gameTier: number | null
}

export interface ModTotal {
  readonly key: string
  readonly templates: readonly string[]
  readonly values: readonly number[]
  readonly parts: readonly ModPart[]
}

export interface ModPair {
  readonly key: string
  readonly first: ModTotal
  readonly second: ModTotal
  readonly difference: readonly number[]
}

export interface PropertyValue {
  readonly key: string
  readonly name: string | null
  readonly texts: readonly string[]
  readonly value: number | DamageRange | null
}

export interface PropertyPair {
  readonly key: string
  readonly first: PropertyValue
  readonly second: PropertyValue
  readonly difference: number | DamageRange | null
}

export interface ItemTotals {
  readonly dps: { readonly physical: number; readonly elemental: number } | null
  readonly resistance: { readonly elemental: number; readonly chaos: number }
  readonly life: number
  readonly mana: number
  readonly energyShield: {
    readonly fromMods: number
    readonly property: number | null
  }
}

export interface Unrevealed {
  readonly prefixes: number
  readonly suffixes: number
}

export interface ItemSide {
  readonly name: string | null
  readonly baseType: string | null
  readonly itemClass: string | null
  readonly rarity: Rarity
  readonly totals: ItemTotals
  readonly unrevealed: Unrevealed
  readonly unparsedLineCount: number
}

export interface ItemComparison {
  readonly first: ItemSide
  readonly second: ItemSide
  readonly sameClass: boolean | null
  readonly mods: {
    readonly both: readonly ModPair[]
    readonly onlyFirst: readonly ModTotal[]
    readonly onlySecond: readonly ModTotal[]
  }
  readonly properties: {
    readonly both: readonly PropertyPair[]
    readonly onlyFirst: readonly PropertyValue[]
    readonly onlySecond: readonly PropertyValue[]
  }
}

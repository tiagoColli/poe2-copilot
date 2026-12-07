export type Rarity =
  'normal' | 'magic' | 'rare' | 'unique' | 'currency' | 'gem' | 'other'

export type ItemTextFormat = 'plain' | 'advanced' | 'either'

export type BaseType =
  | { readonly resolved: true; readonly name: string }
  | { readonly resolved: false }

export interface ItemPropertyPart {
  readonly min: number
  readonly max: number
  readonly tag?: string
}

export interface ItemProperty {
  readonly text: string
  readonly name?: string
  readonly value?: string
  readonly augmented: boolean
  readonly parts: readonly ItemPropertyPart[]
}

export type RequirementKey = 'level' | 'strength' | 'dexterity' | 'intelligence'

export interface Requirements {
  readonly level?: number
  readonly strength?: number
  readonly dexterity?: number
  readonly intelligence?: number
  readonly augmented: readonly RequirementKey[]
  readonly unmet: readonly RequirementKey[]
  readonly other: readonly string[]
  readonly lines: readonly string[]
}

export interface ItemFlags {
  readonly corrupted: boolean
  readonly unidentified: boolean
  readonly mirrored: boolean
  readonly sanctified: boolean
  readonly fractured: boolean
  readonly unmodifiable: boolean
  readonly cannotUse: boolean
  readonly unidentifiedTier?: number
  readonly twiceCorrupted?: true
}

export interface GemInfo {
  readonly tags: readonly string[]
  readonly level?: number
  readonly text: readonly (readonly string[])[]
}

export type ModSource =
  | 'explicit'
  | 'implicit'
  | 'rune'
  | 'enchant'
  | 'desecrated'
  | 'fractured'
  | 'crafted'

export type ModHeaderKind =
  'prefix' | 'suffix' | 'implicit' | 'unique' | 'enchant'

export type HeaderSourcePrefix = 'desecrated' | 'fractured' | 'crafted'

export interface ModHeader {
  readonly text: string
  readonly kind: ModHeaderKind
  readonly sourcePrefix?: HeaderSourcePrefix
  readonly name?: string
  readonly tier?: number
  readonly rank?: number
  readonly level?: number
  readonly tags: readonly string[]
  readonly note?: string
}

export interface ModValue {
  readonly value: number
  readonly original?: number
  readonly range?: { readonly from: number; readonly to: number }
}

export interface ModLine {
  readonly text: string
  readonly template: string
  readonly values: readonly ModValue[]
  readonly suffix?: ModSource
  readonly unscalable?: true
}

export interface ItemMod {
  readonly source: ModSource
  readonly type?: 'prefix' | 'suffix'
  readonly header?: ModHeader
  readonly unrevealed?: true
  readonly text: string
  readonly template: string
  readonly values: readonly ModValue[]
  readonly lines: readonly ModLine[]
  readonly reminderText: readonly string[]
}

export interface UnparsedLine {
  readonly text: string
  readonly section: number
  readonly reason: string
}

export interface ParsedItem {
  readonly format: ItemTextFormat
  readonly itemClass?: string
  readonly rarity: Rarity
  readonly rarityText: string
  readonly name?: string
  readonly baseType: BaseType
  readonly properties: readonly ItemProperty[]
  readonly requirements: Requirements
  readonly itemLevel?: number
  readonly sockets?: readonly string[]
  readonly stack?: { readonly size: number; readonly max: number }
  readonly grantedSkills: readonly string[]
  readonly gem?: GemInfo
  readonly flags: ItemFlags
  readonly mods: readonly ItemMod[]
  readonly description: readonly string[]
  readonly flavourText: readonly string[]
  readonly note?: string
  readonly unparsedLines: readonly UnparsedLine[]
}

export type ItemTextErrorCode = 'not-an-item' | 'internal'

export interface ItemTextError {
  readonly code: ItemTextErrorCode
  readonly message: string
}

export type ParseItemTextResult =
  | { readonly ok: true; readonly item: ParsedItem }
  | { readonly ok: false; readonly error: ItemTextError }

export interface ParseItemTextOptions {
  readonly baseTypes?: readonly string[]
}

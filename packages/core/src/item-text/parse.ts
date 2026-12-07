import {
  isFlagSection,
  readFlag,
  readGrantedSkill,
  readItemLevel,
  readNote,
  readSockets,
  readStack,
  type FlagName,
} from './flags.ts'
import { detectFormat } from './format.ts'
import { readGemLine } from './gem.ts'
import { magicBaseType } from './magic-name.ts'
import { isHeaderLine } from './mod-header.ts'
import { lineSuffix } from './mod-line.ts'
import { groupMods } from './mods.ts'
import { readNamePlate } from './name-plate.ts'
import { normalizeLines } from './normalize.ts'
import { isPropertySection, readProperty } from './properties.ts'
import {
  isRequirementLine,
  NO_REQUIREMENTS,
  readRequirements,
} from './requirements.ts'
import { splitSections, type Section, type SourceLine } from './sections.ts'
import { LineClaims, type TraceEntry } from './trace.ts'
import type {
  BaseType,
  ItemMod,
  ItemProperty,
  ParsedItem,
  ParseItemTextOptions,
  ParseItemTextResult,
  Rarity,
  Requirements,
  UnparsedLine,
} from './types.ts'

export const UNREAD_LINE = 'line not readable in this section'
export const UNCLAIMED_LINE = 'no recognizer claimed this line'
export const DUPLICATE_SECTION = 'a second section of a kind the item has once'

export interface TracedParse {
  readonly result: ParseItemTextResult
  readonly trace: readonly TraceEntry[]
}

interface MutableFlags {
  corrupted: boolean
  unidentified: boolean
  mirrored: boolean
  sanctified: boolean
  fractured: boolean
  unmodifiable: boolean
  cannotUse: boolean
  unidentifiedTier?: number
  twiceCorrupted?: true
}

type SingleOwner = 'itemLevel' | 'sockets' | 'stack' | 'note'

interface RequirementLine {
  readonly line: SourceLine
  readonly section: number
}

function notAnItem(message: string): ParseItemTextResult {
  return { ok: false, error: { code: 'not-an-item', message } }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function linesOf(section: Section): string[] {
  return section.lines.map(line => line.text)
}

function hasHeader(section: Section): boolean {
  return section.lines.some(line => isHeaderLine(line.text))
}

function hasSourceSuffix(section: Section): boolean {
  return section.lines.some(line => lineSuffix(line.text) !== undefined)
}

function startsRequirementsOrItemLevel(section: Section): boolean {
  const first = section.lines[0]?.text
  return (
    first !== undefined &&
    (isRequirementLine(first) || readItemLevel(first) !== undefined)
  )
}

function endsSentences(section: Section): boolean {
  return (
    section.lines.length > 0 &&
    section.lines.every(line => line.text.endsWith('.'))
  )
}

class ItemBuilder {
  readonly claims: LineClaims
  readonly properties: ItemProperty[] = []
  readonly grantedSkills: string[] = []
  readonly description: string[] = []
  readonly flavourText: string[] = []
  readonly unparsedLines: UnparsedLine[] = []
  readonly requirementLines: RequirementLine[] = []
  readonly gemTags: string[] = []
  readonly gemText: string[][] = []
  readonly flags: MutableFlags = {
    corrupted: false,
    unidentified: false,
    mirrored: false,
    sanctified: false,
    fractured: false,
    unmodifiable: false,
    cannotUse: false,
  }
  itemLevel: number | undefined
  sockets: string[] | undefined
  stack: { size: number; max: number } | undefined
  note: string | undefined
  gemLevel: number | undefined

  constructor(lines: readonly string[]) {
    this.claims = new LineClaims(lines)
  }

  reject(line: SourceLine, section: number, reason: string): void {
    this.claims.claim(
      line.line,
      'unparsed',
      `unparsedLines.${String(this.unparsedLines.length)}`,
    )
    this.unparsedLines.push({ text: line.text, section, reason })
  }

  rejectRest(section: Section, from: number, reason = UNREAD_LINE): void {
    for (const line of section.lines.slice(from)) {
      this.reject(line, section.index, reason)
    }
  }

  /** Claims the first line of a section the item has once; a repeat is unparsed. */
  claimOnce(section: Section, owner: SingleOwner, taken: boolean): boolean {
    const [first] = section.lines
    if (taken || first === undefined) {
      this.rejectRest(section, 0, DUPLICATE_SECTION)
      return false
    }
    this.claims.claim(first.line, owner, owner)
    return true
  }

  addProperty(line: SourceLine, property: ItemProperty): void {
    this.claims.claim(
      line.line,
      'property',
      `properties.${String(this.properties.length)}`,
    )
    this.properties.push(property)
  }

  addText(section: Section, owner: 'description' | 'flavour'): void {
    const [target, field] =
      owner === 'flavour'
        ? [this.flavourText, 'flavourText']
        : [this.description, 'description']
    for (const line of section.lines) {
      this.claims.claim(line.line, owner, `${field}.${String(target.length)}`)
      target.push(line.text)
    }
  }

  setFlag(line: SourceLine, flag: FlagName, tier?: number): void {
    this.claims.claim(line.line, 'flag', `flags.${flag}`)
    if (flag === 'twiceCorrupted') {
      this.flags.corrupted = true
      this.flags.twiceCorrupted = true
    } else {
      this.flags[flag] = true
    }
    if (tier !== undefined) this.flags.unidentifiedTier = tier
  }

  /** Reads a section that one fixed kind of line identifies; false when none does. */
  readSmallSection(section: Section): boolean {
    const [first] = section.lines
    if (first === undefined) return true
    const texts = linesOf(section)

    if (isRequirementLine(first.text)) {
      for (const line of section.lines) {
        this.requirementLines.push({ line, section: section.index })
      }
      return true
    }
    if (this.readSingleValueSection(section, first.text)) return true
    if (isFlagSection(texts)) {
      for (const line of section.lines) {
        const flag = readFlag(line.text)
        if (flag !== undefined) this.setFlag(line, flag.flag, flag.tier)
      }
      return true
    }
    if (texts.every(text => readGrantedSkill(text) !== undefined)) {
      for (const line of section.lines) {
        this.claims.claim(
          line.line,
          'grantedSkill',
          `grantedSkills.${String(this.grantedSkills.length)}`,
        )
        this.grantedSkills.push(readGrantedSkill(line.text) ?? line.text)
      }
      return true
    }
    return false
  }

  /** Item level, sockets, stack size and note: one each per item. */
  readSingleValueSection(section: Section, first: string): boolean {
    const itemLevel = readItemLevel(first)
    if (itemLevel !== undefined) {
      if (this.claimOnce(section, 'itemLevel', this.itemLevel !== undefined)) {
        this.itemLevel = itemLevel
        this.rejectRest(section, 1)
      }
      return true
    }
    const sockets = readSockets(first)
    if (sockets !== undefined) {
      if (this.claimOnce(section, 'sockets', this.sockets !== undefined)) {
        this.sockets = sockets
        this.rejectRest(section, 1)
      }
      return true
    }
    const stack = readStack(first)
    if (stack !== undefined) {
      if (this.claimOnce(section, 'stack', this.stack !== undefined)) {
        this.stack = stack
        for (const line of section.lines.slice(1)) {
          this.addProperty(line, readProperty(line.text))
        }
      }
      return true
    }
    const note = readNote(first)
    if (note === undefined) return false
    if (this.claimOnce(section, 'note', this.note !== undefined)) {
      this.note = note
      this.rejectRest(section, 1)
    }
    return true
  }

  readGemSections(sections: readonly Section[], firstBody: number): void {
    for (const section of sections) {
      if (section.index !== firstBody) {
        const path = `gem.text.${String(this.gemText.length)}`
        section.lines.forEach((line, i) => {
          this.claims.claim(line.line, 'gem', `${path}.${String(i)}`)
        })
        this.gemText.push(linesOf(section))
        continue
      }
      for (const line of section.lines) {
        const gemLine = readGemLine(line.text)
        if (gemLine.kind === 'tags') {
          this.claims.claim(line.line, 'gem', 'gem.tags')
          this.gemTags.push(...gemLine.tags)
        } else if (gemLine.kind === 'level') {
          this.claims.claim(line.line, 'gem', 'gem.level')
          this.gemLevel = gemLine.level
        } else {
          this.addProperty(line, gemLine.property)
        }
      }
    }
  }

  requirements(): Requirements {
    if (this.requirementLines.length === 0) return NO_REQUIREMENTS
    const read = readRequirements(
      this.requirementLines.map(entry => entry.line.text),
    )
    read.read.forEach((index, k) => {
      const entry = this.requirementLines[index]
      if (entry !== undefined) {
        this.claims.claim(
          entry.line.line,
          'requirement',
          `requirements.lines.${String(k)}`,
        )
      }
    })
    for (const index of read.unread) {
      const entry = this.requirementLines[index]
      if (entry !== undefined) {
        this.reject(entry.line, entry.section, UNREAD_LINE)
      }
    }
    return read.requirements
  }

  claimMods(sections: readonly Section[], advanced: boolean): ItemMod[] {
    const grouped = groupMods(sections, advanced)
    grouped.mods.forEach((entry, i) => {
      const path = `mods.${String(i)}`
      if (entry.headerLine !== undefined) {
        this.claims.claim(entry.headerLine, 'modHeader', `${path}.header`)
      }
      entry.lineNumbers.forEach((line, j) => {
        this.claims.claim(line, 'mod', `${path}.lines.${String(j)}`)
      })
      entry.reminderLines.forEach((line, j) => {
        this.claims.claim(line, 'reminder', `${path}.reminderText.${String(j)}`)
      })
    })
    for (const rejected of grouped.rejected) {
      this.reject(rejected.line, rejected.section, rejected.reason)
    }
    return grouped.mods.map(entry => entry.mod)
  }

  rejectUnclaimed(sections: readonly Section[]): void {
    for (const section of sections) {
      for (const line of section.lines) {
        if (!this.claims.isClaimed(line.line)) {
          this.reject(line, section.index, UNCLAIMED_LINE)
        }
      }
    }
  }
}

function sortDescriptionAndFlavour(
  builder: ItemBuilder,
  left: readonly Section[],
  rarity: Rarity,
  advanced: boolean,
  body: readonly Section[],
): Section[] {
  if (rarity === 'currency') {
    for (const section of left) builder.addText(section, 'description')
    return []
  }
  const identifiedUnique = rarity === 'unique' && !builder.flags.unidentified
  let rest = [...left]

  if (identifiedUnique && advanced) {
    const lastHeader = Math.max(
      ...body.filter(hasHeader).map(section => section.index),
    )
    const after = rest.filter(
      section => section.index > lastHeader && !hasSourceSuffix(section),
    )
    after.forEach((section, i) => {
      builder.addText(section, i === 0 ? 'flavour' : 'description')
    })
    rest = rest.filter(section => !after.includes(section))
  }

  const sentences = rest.filter(endsSentences)
  for (const section of sentences) builder.addText(section, 'description')
  rest = rest.filter(section => !sentences.includes(section))

  const unsuffixed = rest.filter(section => !hasSourceSuffix(section))
  const last = unsuffixed.at(-1)
  if (
    identifiedUnique &&
    !advanced &&
    unsuffixed.length >= 2 &&
    last !== undefined
  ) {
    builder.addText(last, 'flavour')
    rest = rest.filter(section => section !== last)
  }
  return rest
}

function parseText(text: string, options: ParseItemTextOptions): TracedParse {
  const baseTypes =
    options.baseTypes === undefined ? undefined : [...options.baseTypes]
  const lines = normalizeLines(text)
  const builder = new ItemBuilder(lines)
  const split = splitSections(lines)
  for (const line of split.separators) builder.claims.claim(line, 'separator')
  for (const line of split.blanks) builder.claims.claim(line, 'blank')

  const plateResult = readNamePlate(split.sections)
  if (!plateResult.ok) {
    return {
      result: notAnItem(plateResult.message),
      trace: builder.claims.entries(),
    }
  }
  const plate = plateResult.plate
  for (const claim of plate.claims) {
    builder.claims.claim(claim.line, claim.owner, claim.path)
  }
  builder.flags.cannotUse = plate.cannotUse

  const body = split.sections.slice(plate.bodyStart)
  const advanced = body.some(hasHeader)
  let left = body.filter(
    section => section.lines.length > 0 && !builder.readSmallSection(section),
  )

  if (plate.rarity === 'gem') {
    builder.readGemSections(left, plate.bodyStart)
    left = []
  }
  const levelSection = body.find(startsRequirementsOrItemLevel)?.index
  left = left.filter(section => {
    const first = section.index === plate.bodyStart
    const beforeItemLevel =
      levelSection !== undefined && section.index < levelSection
    if (!isPropertySection(linesOf(section), first, beforeItemLevel)) {
      return true
    }
    for (const line of section.lines) {
      builder.addProperty(line, readProperty(line.text))
    }
    return false
  })

  const modSections = sortDescriptionAndFlavour(
    builder,
    left,
    plate.rarity,
    advanced,
    body,
  )
  const mods = builder.claimMods(modSections, advanced)
  const requirements = builder.requirements()
  builder.rejectUnclaimed(split.sections)

  const baseType: BaseType =
    plate.magicNameLine === undefined
      ? plate.baseType
      : magicBaseType(plate.magicNameLine, {
          headers: mods.flatMap(mod =>
            mod.header === undefined ? [] : [mod.header],
          ),
          unidentified: builder.flags.unidentified,
          ...(baseTypes === undefined ? {} : { baseTypes }),
        })

  const item: ParsedItem = {
    format: detectFormat(advanced, mods),
    ...(plate.itemClass === undefined ? {} : { itemClass: plate.itemClass }),
    rarity: plate.rarity,
    rarityText: plate.rarityText,
    ...(plate.name === undefined ? {} : { name: plate.name }),
    baseType,
    properties: builder.properties,
    requirements,
    ...(builder.itemLevel === undefined
      ? {}
      : { itemLevel: builder.itemLevel }),
    ...(builder.sockets === undefined ? {} : { sockets: builder.sockets }),
    ...(builder.stack === undefined ? {} : { stack: builder.stack }),
    grantedSkills: builder.grantedSkills,
    ...(plate.rarity === 'gem'
      ? {
          gem: {
            tags: builder.gemTags,
            ...(builder.gemLevel === undefined
              ? {}
              : { level: builder.gemLevel }),
            text: builder.gemText,
          },
        }
      : {}),
    flags: { ...builder.flags },
    mods,
    description: builder.description,
    flavourText: builder.flavourText,
    ...(builder.note === undefined ? {} : { note: builder.note }),
    unparsedLines: builder.unparsedLines,
  }
  return { result: { ok: true, item }, trace: builder.claims.entries() }
}

export function parseItemTextTraced(
  text: string,
  options: ParseItemTextOptions | null = {},
): TracedParse {
  if (typeof text !== 'string') {
    return { result: notAnItem('the input is not text'), trace: [] }
  }
  try {
    return parseText(text, options ?? {})
  } catch (error) {
    return {
      result: {
        ok: false,
        error: {
          code: 'internal',
          message: `item text parser failed: ${errorName(error)}`,
        },
      },
      trace: [],
    }
  }
}

export function parseItemText(
  text: string,
  options: ParseItemTextOptions = {},
): ParseItemTextResult {
  return parseItemTextTraced(text, options).result
}

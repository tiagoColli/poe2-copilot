import type { Section, SourceLine } from './sections.ts'
import type { BaseType, Rarity } from './types.ts'

// Example: `Item Class: Bows`
const ITEM_CLASS = /^Item Class: (.+)$/
// Example: `Rarity: Rare`
const RARITY = /^Rarity: (.+)$/
// Example: `You cannot use this item. Its stats will be ignored`
const CANNOT_USE = 'You cannot use this item'
// Example: `Superior Divine Crown`
const SUPERIOR = 'Superior '

const RARITIES: ReadonlyMap<string, Rarity> = new Map([
  ['Normal', 'normal'],
  ['Magic', 'magic'],
  ['Rare', 'rare'],
  ['Unique', 'unique'],
  ['Currency', 'currency'],
  ['Gem', 'gem'],
])

export interface NamePlateClaim {
  readonly line: number
  readonly owner: 'namePlate' | 'cannotUse'
  readonly path: string
}

export interface NamePlate {
  readonly itemClass?: string
  readonly rarity: Rarity
  readonly rarityText: string
  readonly name?: string
  readonly baseType: BaseType
  readonly magicNameLine?: string
  readonly cannotUse: boolean
  readonly bodyStart: number
  readonly claims: readonly NamePlateClaim[]
}

export type NamePlateResult =
  | { readonly ok: true; readonly plate: NamePlate }
  | { readonly ok: false; readonly message: string }

function rarityOf(text: string): Rarity {
  return RARITIES.get(text) ?? 'other'
}

interface Names {
  readonly name?: string
  readonly baseType: BaseType
  readonly magicNameLine?: string
  readonly paths: readonly string[]
}

function namesFor(rarity: Rarity, lines: readonly string[]): Names {
  const [first, second] = lines
  if (first === undefined) {
    return { baseType: { resolved: false }, paths: [] }
  }
  if (second !== undefined) {
    return {
      name: first,
      baseType: { resolved: true, name: second },
      paths: ['name', 'baseType.name'],
    }
  }
  switch (rarity) {
    case 'normal':
      return {
        name: first,
        baseType: {
          resolved: true,
          name: first.startsWith(SUPERIOR)
            ? first.slice(SUPERIOR.length)
            : first,
        },
        paths: ['name'],
      }
    case 'rare':
    case 'unique':
      return {
        baseType: { resolved: true, name: first },
        paths: ['baseType.name'],
      }
    case 'magic':
      return {
        name: first,
        baseType: { resolved: false },
        magicNameLine: first,
        paths: ['name'],
      }
    default:
      return {
        name: first,
        baseType: { resolved: true, name: first },
        paths: ['name'],
      }
  }
}

export function readNamePlate(sections: readonly Section[]): NamePlateResult {
  const first = sections[0]?.lines ?? []
  const cannotUseLine = first.find(line => line.text.startsWith(CANNOT_USE))
  const plateLines: readonly SourceLine[] = first.filter(
    line => line !== cannotUseLine,
  )
  let bodyStart = 1
  const claims: NamePlateClaim[] = []
  if (cannotUseLine !== undefined) {
    claims.push({
      line: cannotUseLine.line,
      owner: 'cannotUse',
      path: 'flags.cannotUse',
    })
  }

  let index = 0
  const classMatch = ITEM_CLASS.exec(plateLines[0]?.text ?? '')
  const classLine = classMatch === null ? undefined : plateLines[0]
  if (classLine !== undefined) {
    claims.push({ line: classLine.line, owner: 'namePlate', path: 'itemClass' })
    index = 1
  }
  const rarityLine = plateLines[index]
  const rarityMatch = RARITY.exec(rarityLine?.text ?? '')
  const rarityText = rarityMatch?.[1]
  if (rarityLine === undefined || rarityText === undefined) {
    return { ok: false, message: 'the text has no Rarity line' }
  }
  claims.push({ line: rarityLine.line, owner: 'namePlate', path: 'rarityText' })

  let nameLines: readonly SourceLine[] = plateLines.slice(index + 1)
  if (cannotUseLine !== undefined && nameLines.length === 0) {
    nameLines = sections[1]?.lines ?? []
    bodyStart = 2
  }
  if (nameLines.length === 0 || nameLines.length > 2) {
    return {
      ok: false,
      message: `the item has ${String(nameLines.length)} name lines, expected 1 or 2`,
    }
  }

  const rarity = rarityOf(rarityText)
  const names = namesFor(
    rarity,
    nameLines.map(line => line.text),
  )
  nameLines.forEach((line, i) => {
    claims.push({
      line: line.line,
      owner: 'namePlate',
      path: names.paths[i] ?? 'name',
    })
  })

  const plate: NamePlate = {
    ...(classMatch?.[1] === undefined ? {} : { itemClass: classMatch[1] }),
    rarity,
    rarityText,
    ...(names.name === undefined ? {} : { name: names.name }),
    baseType: names.baseType,
    ...(names.magicNameLine === undefined
      ? {}
      : { magicNameLine: names.magicNameLine }),
    cannotUse: cannotUseLine !== undefined,
    bodyStart,
    claims,
  }
  return { ok: true, plate }
}

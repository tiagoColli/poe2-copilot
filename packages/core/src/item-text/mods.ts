import { isHeaderLine, readModHeader } from './mod-header.ts'
import { readModLine } from './mod-line.ts'
import type { Section, SourceLine } from './sections.ts'
import type { ItemMod, ModHeader, ModLine, ModSource } from './types.ts'

export const UNKNOWN_HEADER = 'unknown mod header'
export const NO_HEADER = 'line without header in advanced text'
export const NO_MOD_FOR_REMINDER = 'reminder text without a mod'

// Example: `(Bolts are reloaded automatically)`
const REMINDER = /^\(.*\)$/

export interface ModEntry {
  readonly mod: ItemMod
  readonly headerLine?: number
  readonly lineNumbers: readonly number[]
  readonly reminderLines: readonly number[]
}

export interface RejectedLine {
  readonly line: SourceLine
  readonly section: number
  readonly reason: string
}

export interface GroupedMods {
  readonly mods: readonly ModEntry[]
  readonly rejected: readonly RejectedLine[]
}

interface Draft {
  readonly header?: ModHeader
  readonly headerLine?: number
  readonly lines: ModLine[]
  readonly lineNumbers: number[]
  readonly reminderText: string[]
  readonly reminderLines: number[]
}

function draft(header?: ModHeader, headerLine?: number): Draft {
  return {
    ...(header === undefined ? {} : { header }),
    ...(headerLine === undefined ? {} : { headerLine }),
    lines: [],
    lineNumbers: [],
    reminderText: [],
    reminderLines: [],
  }
}

function addLine(target: Draft, line: SourceLine, modLine: ModLine): void {
  target.lines.push(modLine)
  target.lineNumbers.push(line.line)
}

function sourceOf(lines: readonly ModLine[], header?: ModHeader): ModSource {
  const suffixed = lines.find(line => line.suffix !== undefined)?.suffix
  if (suffixed !== undefined) return suffixed
  if (header?.kind === 'implicit') return 'implicit'
  if (header?.kind === 'enchant') return 'enchant'
  return header?.sourcePrefix ?? 'explicit'
}

function finish(target: Draft): ModEntry {
  const { header, lines } = target
  const type =
    header?.kind === 'prefix' || header?.kind === 'suffix'
      ? header.kind
      : undefined
  const mod: ItemMod = {
    source: sourceOf(lines, header),
    ...(type === undefined ? {} : { type }),
    ...(header === undefined ? {} : { header }),
    text: lines.map(line => line.text).join('\n'),
    template: lines.map(line => line.template).join('\n'),
    values: lines.flatMap(line => line.values),
    lines,
    reminderText: target.reminderText,
  }
  return {
    mod,
    ...(target.headerLine === undefined
      ? {}
      : { headerLine: target.headerLine }),
    lineNumbers: target.lineNumbers,
    reminderLines: target.reminderLines,
  }
}

function isRuneOrEnchant(line: ModLine): boolean {
  return line.suffix === 'rune' || line.suffix === 'enchant'
}

export function groupMods(
  sections: readonly Section[],
  advanced: boolean,
): GroupedMods {
  const drafts: Draft[] = []
  const rejected: RejectedLine[] = []

  for (const section of sections) {
    let open: Draft | undefined
    let last: Draft | undefined
    const reject = (line: SourceLine, reason: string): void => {
      rejected.push({ line, section: section.index, reason })
    }
    const single = (line: SourceLine, modLine: ModLine): void => {
      const target = draft()
      addLine(target, line, modLine)
      drafts.push(target)
      last = target
    }

    for (const line of section.lines) {
      if (REMINDER.test(line.text)) {
        if (last !== undefined) {
          last.reminderText.push(line.text)
          last.reminderLines.push(line.line)
        } else if (advanced) {
          reject(line, NO_MOD_FOR_REMINDER)
        } else {
          single(line, readModLine(line.text))
        }
        continue
      }
      if (!advanced) {
        single(line, readModLine(line.text))
        continue
      }
      if (isHeaderLine(line.text)) {
        const header = readModHeader(line.text)
        if (header === undefined) {
          reject(line, UNKNOWN_HEADER)
          open = undefined
          last = undefined
        } else {
          open = draft(header, line.line)
          last = open
          drafts.push(open)
        }
        continue
      }
      const modLine = readModLine(line.text)
      if (isRuneOrEnchant(modLine)) {
        single(line, modLine)
        open = undefined
      } else if (open !== undefined) {
        addLine(open, line, modLine)
      } else {
        reject(line, NO_HEADER)
      }
    }
  }

  return { mods: drafts.map(finish), rejected }
}

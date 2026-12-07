import { isHeaderLine, readModHeader } from './mod-header.ts'
import { readModLine } from './mod-line.ts'
import type { Section, SourceLine } from './sections.ts'
import type { ItemMod, ModHeader, ModLine, ModSource } from './types.ts'

export const UNKNOWN_HEADER = 'unknown mod header'
export const NO_HEADER = 'line without header in advanced text'
export const NO_MOD_FOR_REMINDER = 'reminder text without a mod'
export const HEADER_WITHOUT_LINES = 'mod header without lines'

// Example: `(Bolts are reloaded automatically)`
const REMINDER = /^\(.*\)$/
const VEILED_NAME = 'Veiled'
// Example: `Desecrated Prefix` under `{ Prefix Modifier "Veiled" }`
const UNREVEALED_LINE = /^Desecrated (?:Prefix|Suffix)$/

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
  readonly headerLine?: SourceLine
  readonly lines: ModLine[]
  readonly lineNumbers: number[]
  readonly reminders: SourceLine[]
}

function draft(header?: ModHeader, headerLine?: SourceLine): Draft {
  return {
    ...(header === undefined ? {} : { header }),
    ...(headerLine === undefined ? {} : { headerLine }),
    lines: [],
    lineNumbers: [],
    reminders: [],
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

function isUnrevealed(lines: readonly ModLine[], header?: ModHeader): boolean {
  const [only, ...others] = lines
  return (
    header?.name === VEILED_NAME &&
    only !== undefined &&
    others.length === 0 &&
    UNREVEALED_LINE.test(only.text)
  )
}

function finish(target: Draft): ModEntry {
  const { header, lines } = target
  const unrevealed = isUnrevealed(lines, header)
  const type =
    header?.kind === 'prefix' || header?.kind === 'suffix'
      ? header.kind
      : undefined
  const mod: ItemMod = {
    source: unrevealed ? 'desecrated' : sourceOf(lines, header),
    ...(type === undefined ? {} : { type }),
    ...(header === undefined ? {} : { header }),
    ...(unrevealed ? { unrevealed: true as const } : {}),
    text: lines.map(line => line.text).join('\n'),
    template: lines.map(line => line.template).join('\n'),
    values: lines.flatMap(line => line.values),
    lines,
    reminderText: target.reminders.map(line => line.text),
  }
  return {
    mod,
    ...(target.headerLine === undefined
      ? {}
      : { headerLine: target.headerLine.line }),
    lineNumbers: target.lineNumbers,
    reminderLines: target.reminders.map(line => line.line),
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
    const close = (): void => {
      if (open?.headerLine !== undefined && open.lines.length === 0) {
        reject(open.headerLine, HEADER_WITHOUT_LINES)
        open.reminders.forEach(line => {
          reject(line, NO_MOD_FOR_REMINDER)
        })
      }
      open = undefined
    }

    for (const line of section.lines) {
      if (REMINDER.test(line.text)) {
        if (last !== undefined) {
          last.reminders.push(line)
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
        close()
        const header = readModHeader(line.text)
        if (header === undefined) {
          reject(line, UNKNOWN_HEADER)
          last = undefined
        } else {
          open = draft(header, line)
          last = open
        }
        continue
      }
      const modLine = readModLine(line.text)
      if (isRuneOrEnchant(modLine)) {
        close()
        single(line, modLine)
      } else if (open !== undefined) {
        if (open.lines.length === 0) drafts.push(open)
        addLine(open, line, modLine)
      } else {
        reject(line, NO_HEADER)
      }
    }
    close()
  }

  return { mods: drafts.map(finish), rejected }
}

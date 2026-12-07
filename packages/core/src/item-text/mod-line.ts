import { NUMBER, toNumber } from './numbers.ts'
import type { ModLine, ModSource, ModValue } from './types.ts'

const SOURCE_SUFFIXES: readonly (readonly [string, ModSource])[] = [
  [' (added rune)', 'rune'],
  [' (rune)', 'rune'],
  [' (enchant)', 'enchant'],
  [' (implicit)', 'implicit'],
  [' (desecrated)', 'desecrated'],
  [' (fractured)', 'fractured'],
  [' (crafted)', 'crafted'],
]

// Example: `Area has patches of Shocked Ground — Unscalable Value`
const UNSCALABLE = ' — Unscalable Value'

// Examples: `-10(-15--5)%` (a range), `10(8)` (the original of a changed fixed value)
const VALUE = new RegExp(
  String.raw`(?<![\d.,])([+-]?)(${NUMBER})(?:\((-?${NUMBER})-(-?${NUMBER})\)|\((-?${NUMBER})\))?`,
  'g',
)

function readValue(
  value: number,
  from?: string,
  to?: string,
  original?: string,
): ModValue {
  if (from !== undefined && to !== undefined) {
    return { value, range: { from: toNumber(from), to: toNumber(to) } }
  }
  return original === undefined
    ? { value }
    : { value, original: toNumber(original) }
}

export function lineSuffix(
  text: string,
): { readonly source: ModSource; readonly rest: string } | undefined {
  for (const [suffix, source] of SOURCE_SUFFIXES) {
    if (text.endsWith(suffix)) {
      return { source, rest: text.slice(0, -suffix.length) }
    }
  }
  return undefined
}

export function readModLine(text: string): ModLine {
  const suffix = lineSuffix(text)
  let rest = suffix?.rest ?? text
  const unscalable = rest.endsWith(UNSCALABLE)
  if (unscalable) {
    rest = rest.slice(0, -UNSCALABLE.length)
  }
  const values: ModValue[] = []
  const template = rest.replace(
    VALUE,
    (
      _match,
      sign: string,
      number: string,
      from?: string,
      to?: string,
      original?: string,
    ) => {
      const magnitude = toNumber(number)
      const value = sign === '-' ? -magnitude : magnitude
      values.push(readValue(value, from, to, original))
      return `${sign}#`
    },
  )
  return {
    text,
    template,
    values,
    ...(suffix === undefined ? {} : { suffix: suffix.source }),
    ...(unscalable ? { unscalable: true as const } : {}),
  }
}

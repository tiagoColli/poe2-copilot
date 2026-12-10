import type { ToolCallRecord } from '../transcript.ts'

/** A number as written, with every value it can mean (English `1,234.5` or Brazilian `1.234,5`). */
type Token = { raw: string; values: string[] }

const EN_GROUPED = /^\d{1,3}(,\d{3})+(\.\d+)?$/
const BR_GROUPED = /^\d{1,3}(\.\d{3})+(,\d+)?$/
const PLAIN = /^\d+$/
const EN_DECIMAL = /^\d+\.\d+$/
const BR_DECIMAL = /^\d+,\d+$/

const canonical = (text: string): string => String(Number(text))

function readings(raw: string): string[] {
  const values = new Set<string>()
  if (PLAIN.test(raw)) values.add(canonical(raw))
  if (EN_GROUPED.test(raw)) values.add(canonical(raw.replaceAll(',', '')))
  if (EN_DECIMAL.test(raw)) values.add(canonical(raw))
  if (BR_GROUPED.test(raw)) {
    values.add(canonical(raw.replaceAll('.', '').replace(',', '.')))
  }
  if (BR_DECIMAL.test(raw)) values.add(canonical(raw.replace(',', '.')))
  if (values.size === 0) values.add(canonical(raw.replace(/[.,]/g, '')))
  return [...values]
}

// In order of priority: an ISO date, a version, a clock time, a fraction, a number.
const SCAN =
  /(\d{4})-(\d{2})-(\d{2})|(\d+\.\d+\.\d+)|(\d{1,2}:\d{2}(?::\d{2})?)|(\d+\/\d+)|(\d[\d.,]*\d|\d)/gu

const LETTER = /\p{L}/u
const GLUED_BEFORE = /[\p{L}\p{N}]/u

/** The numbers in a text, minus the ones that are not claims: ordinals, clock times, fractions, list markers, glued digits (`T16`), "PoE 2". */
export function numbersIn(text: string): Token[] {
  const withoutMarkers = text.replace(/^[ \t]*\d+[.)][ \t]/gmu, '')
  const tokens: Token[] = []
  for (const match of withoutMarkers.matchAll(SCAN)) {
    const [whole, year, month, day, version, clock, fraction, number] = match
    const start = match.index
    if (year !== undefined && month !== undefined && day !== undefined) {
      for (const part of [year, month, day]) {
        tokens.push({ raw: part, values: [canonical(part)] })
      }
      continue
    }
    if (version !== undefined) {
      tokens.push({ raw: version, values: [`v:${version}`] })
      continue
    }
    if (clock !== undefined || fraction !== undefined) continue
    if (number === undefined) continue
    const before = withoutMarkers.slice(Math.max(0, start - 4), start)
    const previous = withoutMarkers.at(start - 1)
    if (start > 0 && previous !== undefined && GLUED_BEFORE.test(previous)) {
      continue
    }
    if (/poe\s$/iu.test(before)) continue
    const after = withoutMarkers.slice(start + whole.length)
    const next = after.at(0)
    if (next !== undefined && LETTER.test(next)) {
      const suffix = /^\p{L}+/u.exec(after)?.[0] ?? ''
      if (suffix === 'k' || suffix === 'K') {
        for (const value of readings(number)) {
          tokens.push({
            raw: `${number}k`,
            values: [canonical(String(Number(value) * 1000))],
          })
        }
        continue
      }
      if (suffix !== 'c') continue
    }
    tokens.push({ raw: number, values: readings(number) })
  }
  return tokens
}

function collect(value: unknown, into: Set<string>): void {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) into.add(canonical(String(value)))
  } else if (typeof value === 'string') {
    for (const token of numbersIn(value)) {
      for (const reading of token.values) into.add(reading)
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collect(item, into)
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collect(item, into)
  }
}

/** Tools whose results never ground a number: `load_skill` returns instructions, not data. */
const NOT_DATA = new Set(['load_skill'])

/**
 * Every number in the answer is in a successful data tool result, or in the
 * user's message. A number the model chose for a tool input is not allowed
 * unless a result or the user holds it. Derived numbers fail by design; number
 * words ("three") are not checked.
 */
export function numbersGrounded(
  answer: string,
  toolCalls: readonly ToolCallRecord[],
  userText: string,
): { ok: boolean; missing: string[] } {
  const allowed = new Set<string>()
  collect(userText, allowed)
  for (const call of toolCalls) {
    if (!call.ok || NOT_DATA.has(call.name)) continue
    collect(call.result, allowed)
  }
  const missing = numbersIn(answer)
    .filter(token => !token.values.some(value => allowed.has(value)))
    .map(token => token.raw)
  return { ok: missing.length === 0, missing }
}

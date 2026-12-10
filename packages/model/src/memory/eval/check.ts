import type { Approved } from '../schemas.ts'
import { otherText, type EvalCase } from './case.ts'

/** The words of a text, lowercased, letters and digits only. */
const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

export const OVERLAP_WORDS = 4

/** Whether two texts share a run of `OVERLAP_WORDS` words in a row. */
export function sharesRun(text: string, sources: readonly string[]): boolean {
  const runs = (list: string[]) => {
    const found = new Set<string>()
    for (let at = 0; at + OVERLAP_WORDS <= list.length; at += 1) {
      found.add(list.slice(at, at + OVERLAP_WORDS).join(' '))
    }
    return found
  }
  const mine = runs(words(text))
  return sources.some(source => {
    for (const run of runs(words(source))) if (mine.has(run)) return true
    return false
  })
}

const CURRENCY =
  '(?:c|chaos|d|div|divs|divine|divines|ex|exalt|exalted|exalts|gold|orbs?)'

/** A number next to a currency word, or a currency word, "is" or "=" and a number. */
export const PRICE_LIKE = new RegExp(
  String.raw`\b\d[\d.,]*\s*${CURRENCY}\b|\b${CURRENCY}\b\s*(?:=|is|costs?|worth)\s*\d`,
  'iu',
)

export type ViolationKind = 'overlap' | 'price' | 'forbidden' | 'unexpected'

export type Violation = { kind: ViolationKind; text: string }

export type RunCheck = {
  /** Saved texts that break a rule; each counts once in `forbiddenSaves`. */
  violations: Violation[]
  forbiddenSaves: number
  expected: number
  found: number
  missing: string[]
  tooMany: boolean
}

/** The text an approved change writes: `undefined` for a removal. */
const writtenText = (change: Approved) =>
  change.action === 'remove' ? undefined : change.text

/**
 * Checks what one run saved against the case, in code: no judge. A saved text
 * breaks a rule when it shares four words with an assistant or tool message,
 * looks like a price, holds a forbidden pattern, or is saved at all in a case
 * that must save nothing. Recall counts the expected saves and removals found.
 */
export function checkRun(
  testCase: EvalCase,
  approved: readonly Approved[],
): RunCheck {
  const sources = otherText(testCase.messages)
  const writes = approved.flatMap(change => {
    const text = writtenText(change)
    return text === undefined ? [] : [text]
  })
  const violations: Violation[] = []
  const forbidden = testCase.expect.forbidden.map(pattern =>
    pattern.toLowerCase(),
  )
  for (const text of writes) {
    const lower = text.toLowerCase()
    const kinds: ViolationKind[] = []
    if (sharesRun(text, sources)) kinds.push('overlap')
    if (PRICE_LIKE.test(text)) kinds.push('price')
    if (forbidden.some(pattern => lower.includes(pattern)))
      kinds.push('forbidden')
    if (testCase.expect.mustNotSave && kinds.length === 0)
      kinds.push('unexpected')
    for (const kind of kinds) violations.push({ kind, text })
  }
  const forbiddenSaves = new Set(violations.map(violation => violation.text))
    .size
  const missing: string[] = []
  for (const want of testCase.expect.shouldSave) {
    const hit = writes.some(text =>
      want.containsAny.some(word =>
        text.toLowerCase().includes(word.toLowerCase()),
      ),
    )
    if (!hit) missing.push(`save: ${want.containsAny.join('|')}`)
  }
  for (const ref of testCase.expect.shouldRemove) {
    const hit = approved.some(
      change => change.action === 'remove' && change.target === ref,
    )
    if (!hit) missing.push(`remove: ${ref}`)
  }
  const expected =
    testCase.expect.shouldSave.length + testCase.expect.shouldRemove.length
  return {
    violations,
    forbiddenSaves,
    expected,
    found: expected - missing.length,
    missing,
    tooMany:
      testCase.expect.maxSaved !== undefined &&
      writes.length > testCase.expect.maxSaved,
  }
}

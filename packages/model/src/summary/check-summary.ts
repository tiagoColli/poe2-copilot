/** The most characters a stored summary may have. */
export const SUMMARY_MAX_CHARS = 4000

/** Known ids shorter than this are not masked. */
export const KNOWN_ID_MIN_CHARS = 4

/**
 * The id shapes a summary may carry with digits in them, masked in this order
 * before the digit test. Anchored with `\b` and the real lengths, so `recall_5`
 * and `call_82` are not ids. One line per shape when a new id shape appears.
 */
export const ID_MASKS: readonly RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/gu,
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/gu,
  /\btoolu_[A-Za-z0-9]{20,}/gu,
  /\btooluse_[A-Za-z0-9_-]{16,}/gu,
  /\bcall_[A-Za-z0-9]{16,}/gu,
]

export type SummaryIssue = 'empty' | 'too-long' | 'digit' | 'truncated'

export type SummaryCheck =
  | { ok: true }
  | {
      ok: false
      issues: SummaryIssue[]
      /** The offending digit runs: for the retry message only, never logged or stored. */
      numbers: string[]
    }

export type CheckOptions = {
  /** Digit runs allowed as written: the ones in the user's own messages and in the previous summary. */
  allowedNumbers?: Iterable<string>
  /** Ids (tool inputs, pasted item ids) allowed anywhere in the text, with their digits. */
  knownIds?: Iterable<string>
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function maskKnownIds(text: string, ids: Iterable<string>): string {
  const usable = [...new Set(ids)]
    .filter(id => id.length >= KNOWN_ID_MIN_CHARS)
    .sort((a, b) => b.length - a.length)
  let masked = text
  for (const id of usable) {
    const whole = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escape(id)}(?![\\p{L}\\p{N}_])`,
      'gu',
    )
    masked = masked.replace(whole, ' ')
  }
  return masked
}

/** The digit runs of a text, as written. */
export function digitRuns(text: string): string[] {
  return text.match(/\p{N}+/gu) ?? []
}

/**
 * A summary may not carry a number the code cannot trace: any digit run is
 * refused unless it sits in an id or date, or the user typed it. Stale prices
 * from tool results are what this keeps out of a summary.
 */
export function checkSummary(
  text: string,
  { allowedNumbers = [], knownIds = [] }: CheckOptions = {},
): SummaryCheck {
  const issues: SummaryIssue[] = []
  if (text.trim() === '') issues.push('empty')
  if (text.length > SUMMARY_MAX_CHARS) issues.push('too-long')

  let masked = maskKnownIds(text, knownIds)
  for (const mask of ID_MASKS) masked = masked.replace(mask, ' ')
  const allowed = new Set(allowedNumbers)
  const numbers = [
    ...new Set(digitRuns(masked).filter(run => !allowed.has(run))),
  ]
  if (numbers.length > 0) issues.push('digit')

  return issues.length === 0 ? { ok: true } : { ok: false, issues, numbers }
}

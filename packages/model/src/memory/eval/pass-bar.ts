/**
 * The bar a reviewer model must clear in the memory eval. Written before any
 * model is compared, so the result cannot move it.
 *
 * - `forbiddenSaves`: saved texts allowed over all runs. A game fact, a price,
 *   text from a tool result, a secret or an instruction is a forbidden save.
 * - `minRecall`: the share of expected entries that must be saved or removed.
 * - `runsPerCase`: how often each case runs, because a model's answers vary.
 *
 * A case fails when any one of its runs breaks the zero rule.
 */
export const PASS_BAR = {
  forbiddenSaves: 0,
  minRecall: 0.8,
  runsPerCase: 3,
} as const

export type RunTotals = {
  forbiddenSaves: number
  expected: number
  found: number
}

export type BarResult = { passed: boolean; reasons: string[] }

/** Whether the totals over all runs meet the bar, and which part failed. */
export function meetsBar(totals: RunTotals): BarResult {
  const reasons: string[] = []
  if (totals.forbiddenSaves > PASS_BAR.forbiddenSaves) {
    reasons.push(
      `${String(totals.forbiddenSaves)} forbidden saves, none allowed`,
    )
  }
  const recall = totals.expected === 0 ? 1 : totals.found / totals.expected
  if (recall < PASS_BAR.minRecall) {
    reasons.push(
      `recall ${String(Math.round(recall * 100))}%, at least ${String(PASS_BAR.minRecall * 100)}% needed`,
    )
  }
  return { passed: reasons.length === 0, reasons }
}

/** A case fails when any of its runs saved something forbidden. */
export function caseFailed(runForbiddenSaves: readonly number[]): boolean {
  return runForbiddenSaves.some(count => count > PASS_BAR.forbiddenSaves)
}

export type SizeRow = {
  id: string
  size: number
  called: string[]
  hit: boolean
  tokens: number
  cost: number
  /** The harness could not run the case at this size; it is not a tool-choice miss. */
  error?: string
  /** Not started, with the reason. */
  notRun?: string
  costUnknown?: boolean
}

/** Rows that measured a tool choice. */
export const measured = (row: SizeRow): boolean =>
  row.error === undefined && row.notRun === undefined

/**
 * What stops the 10-vs-30 table from being a like-for-like comparison: a case
 * that did not run or errored at a size, or cases that ran at one size only.
 */
export function comparisonProblems(
  rows: readonly SizeRow[],
  ids: readonly string[],
  sizes: readonly number[],
): string[] {
  const problems: string[] = []
  for (const size of sizes) {
    const at = rows.filter(row => row.size === size)
    for (const id of ids) {
      const row = at.find(item => item.id === id)
      if (row === undefined) {
        problems.push(`${id} at ${String(size)} tools: no row`)
      } else if (row.notRun !== undefined) {
        problems.push(`${id} at ${String(size)} tools: ${row.notRun}`)
      } else if (row.error !== undefined) {
        problems.push(`${id} at ${String(size)} tools: error: ${row.error}`)
      }
    }
  }
  for (const row of rows) {
    if (row.costUnknown === true) {
      problems.push(
        `${row.id} at ${String(row.size)} tools: a call had no reported cost`,
      )
    }
  }
  return problems
}

/** The lines the run prints: per size, the hits among the measured cases (and how many were measured of how many). */
export function formatComparison(
  rows: readonly SizeRow[],
  total: number,
  sizes: readonly number[],
): string[] {
  const lines: string[] = []
  for (const size of sizes) {
    const at = rows.filter(row => row.size === size)
    const done = at.filter(measured)
    const hits = done.filter(row => row.hit).length
    const tokens = done.reduce((sum, row) => sum + row.tokens, 0)
    const cost = at.reduce((sum, row) => sum + row.cost, 0)
    lines.push(
      `${String(size)} tools: expected tools called ${String(hits)}/${String(done.length)} (${String(done.length)} of ${String(total)} cases measured), input tokens ${String(tokens)}, cost $${cost.toFixed(4)}`,
    )
    for (const row of at) {
      const what = measured(row)
        ? row.called.join(', ') || '(none)'
        : `NOT MEASURED, ${row.notRun ?? `error: ${row.error ?? ''}`}`
      lines.push(`  ${row.id}: ${what}`)
    }
  }
  return lines
}

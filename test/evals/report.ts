export type CheckResult = {
  check: string
  pass: boolean
  detail?: string
  /** Graded by a model, not by code. */
  judge?: boolean
}

export type CaseRun = {
  id: string
  results: CheckResult[]
  chatCost: number
  judgeCost: number
  /** The harness could not run the case. */
  error?: string
  /** Not started, with the reason (the cost ceiling). */
  notRun?: string
  /** A call reported no cost, so the cost shown is a lower bound. */
  costUnknown?: boolean
}

export type Row = {
  check: string
  passed: number
  total: number
  /** Null when no case ran this check. */
  rate: number | null
  judge: boolean
}

export type Summary = {
  rows: Row[]
  failures: { id: string; check: string; detail: string }[]
  notRun: { id: string; reason: string }[]
  /** Cases with a call that reported no cost. */
  costUnknown: string[]
  chatCost: number
  judgeCost: number
  totalCost: number
}

const label = (result: CheckResult) =>
  result.judge === true ? `${result.check} (judge)` : result.check

/** A pass rate per check, apart for judge checks, and what the run cost. */
export function summarise(runs: readonly CaseRun[]): Summary {
  const rows = new Map<string, Row>()
  const failures: Summary['failures'] = []
  const notRun: Summary['notRun'] = []
  const costUnknown: string[] = []
  let chatCost = 0
  let judgeCost = 0
  for (const run of runs) {
    chatCost += run.chatCost
    judgeCost += run.judgeCost
    if (run.costUnknown === true) costUnknown.push(run.id)
    if (run.notRun !== undefined || run.error !== undefined) {
      notRun.push({
        id: run.id,
        reason: run.notRun ?? `error: ${run.error ?? ''}`,
      })
      continue
    }
    for (const result of run.results) {
      const key = label(result)
      const row = rows.get(key) ?? {
        check: key,
        passed: 0,
        total: 0,
        rate: null,
        judge: result.judge === true,
      }
      row.total += 1
      if (result.pass) row.passed += 1
      else {
        failures.push({ id: run.id, check: key, detail: result.detail ?? '' })
      }
      row.rate = row.passed / row.total
      rows.set(key, row)
    }
  }
  return {
    rows: [...rows.values()],
    failures,
    notRun,
    costUnknown,
    chatCost,
    judgeCost,
    totalCost: chatCost + judgeCost,
  }
}

const percent = (row: Row) =>
  row.rate === null ? '-' : `${String(Math.round(row.rate * 100))}%`

const usd = (value: number) => `$${value.toFixed(4)}`

export function format(summary: Summary): string {
  const lines = [
    'One trial per case: a rate here is an anecdote, not a measurement.',
    '',
    ...summary.rows.map(row =>
      row.total === 0
        ? `${row.check}: -`
        : `${row.check}: ${String(row.passed)}/${String(row.total)} ${percent(row)}`,
    ),
  ]
  if (summary.failures.length > 0) {
    lines.push('', 'Failures:')
    for (const failure of summary.failures) {
      lines.push(`  ${failure.id} ${failure.check} ${failure.detail}`.trimEnd())
    }
  }
  if (summary.notRun.length > 0) {
    lines.push('', 'Not run:')
    for (const item of summary.notRun) {
      lines.push(`  ${item.id} (${item.reason})`)
    }
  }
  if (summary.costUnknown.length > 0) {
    lines.push(
      '',
      `Cost unknown (no reported cost on a call, so the total below is a lower bound): ${summary.costUnknown.join(', ')}`,
    )
  }
  lines.push(
    '',
    `Cost: chat ${usd(summary.chatCost)}, judge ${usd(summary.judgeCost)}, total ${usd(summary.totalCost)}`,
  )
  return lines.join('\n')
}

/** Why the run is red: a failed check, a case that did not run, or a cost that could not be read. Empty means green. */
export function redReasons(summary: Summary): string[] {
  const reasons: string[] = []
  if (summary.failures.length > 0) {
    reasons.push(`${String(summary.failures.length)} check(s) failed`)
  }
  if (summary.notRun.length > 0) {
    reasons.push(`${String(summary.notRun.length)} case(s) did not run`)
  }
  if (summary.costUnknown.length > 0) {
    reasons.push(
      `${String(summary.costUnknown.length)} case(s) had an unknown cost`,
    )
  }
  return reasons
}

export function printSummary(summary: Summary): void {
  console.info(format(summary))
}

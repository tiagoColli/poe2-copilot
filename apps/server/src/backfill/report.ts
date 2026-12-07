import { scrubSecrets, secretKeys, type Env } from '@poe2/core'

export type Outcome = 'stored' | 'already' | 'failed' | 'not attempted'

export type TallyItem = {
  source: string
  league: string
  type: string
  dataset: string
}

export type ReportRow = {
  source: string
  league: string
  type: string
  stored: number
  already: number
  failed: number
  notAttempted: number
}

export type ReportFailure = { source: string; dataset: string; reason: string }

export type ReportSummary = {
  rows: ReportRow[]
  failures: ReportFailure[]
  warnings: string[]
  stops: { source: string; reason: string }[]
  exitCode: 0 | 1
}

export type Tally = {
  record(item: TallyItem, outcome: Outcome, reason?: string): void
  warn(text: string): void
  stop(source: string, reason: string): void
  summary(): ReportSummary
}

const COLUMN: Record<
  Outcome,
  'stored' | 'already' | 'failed' | 'notAttempted'
> = {
  stored: 'stored',
  already: 'already',
  failed: 'failed',
  'not attempted': 'notAttempted',
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const FIELD_MAX = 80
const TEXT_MAX = 300
const UNSAFE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

function printable(text: string, max: number): string {
  const safe = text.replace(UNSAFE, '?')
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function secretsOf(env: Env): string[] {
  return secretKeys.flatMap(key => {
    const value = env[key]
    if (value === undefined || value === '') return []
    const password = URL.parse(value)?.password ?? ''
    return password === '' ? [value] : [value, password, decoded(password)]
  })
}

/** Removes every secret of `env`, the bare database passwords included. */
export function envScrubber(env: Env): (text: string) => string {
  const scrubber = scrubSecrets(secretsOf(env))
  return text => (scrubber ? scrubber(text) : text)
}

/** Counts per source, league and type, failures in the order they happened. */
export function createTally(env: Env): Tally {
  const scrubber = envScrubber(env)
  const scrub = (text: string) => printable(scrubber(text), TEXT_MAX)
  const rows = new Map<string, ReportRow>()
  const failures: ReportFailure[] = []
  const warnings: string[] = []
  const stops: { source: string; reason: string }[] = []

  return {
    record(item, outcome, reason) {
      const source = printable(item.source, FIELD_MAX)
      const league = printable(item.league, FIELD_MAX)
      const type = printable(item.type, FIELD_MAX)
      const key = JSON.stringify([source, league, type])
      const row = rows.get(key) ?? {
        source,
        league,
        type,
        stored: 0,
        already: 0,
        failed: 0,
        notAttempted: 0,
      }
      row[COLUMN[outcome]] += 1
      rows.set(key, row)
      if (outcome === 'failed') {
        failures.push({
          source,
          dataset: scrub(item.dataset),
          reason: scrub(reason ?? 'failed'),
        })
      }
    },
    warn(text) {
      warnings.push(scrub(text))
    },
    stop(source, reason) {
      stops.push({
        source: printable(source, FIELD_MAX),
        reason: scrub(reason),
      })
    },
    summary() {
      const sorted = [...rows.values()].sort(
        (a, b) =>
          byText(a.source, b.source) ||
          byText(a.league, b.league) ||
          byText(a.type, b.type),
      )
      const incomplete =
        failures.length > 0 ||
        stops.length > 0 ||
        sorted.some(row => row.notAttempted > 0)
      return {
        rows: sorted.map(row => ({ ...row })),
        failures: [...failures],
        warnings: [...warnings],
        stops: [...stops],
        exitCode: incomplete ? 1 : 0,
      }
    },
  }
}

const HEADERS = [
  'source',
  'league',
  'type',
  'stored',
  'already',
  'failed',
  'not attempted',
]

/** The report the script prints when it ends. */
export function formatReport(summary: ReportSummary): string {
  const table = [
    HEADERS,
    ...summary.rows.map(row => [
      row.source,
      row.league,
      row.type,
      String(row.stored),
      String(row.already),
      String(row.failed),
      String(row.notAttempted),
    ]),
  ]
  const widths = HEADERS.map((_, column) =>
    Math.max(...table.map(cells => cells[column]?.length ?? 0)),
  )
  const lines = table.map(cells =>
    cells
      .map((cell, column) =>
        column < 3
          ? cell.padEnd(widths[column] ?? 0)
          : cell.padStart(widths[column] ?? 0),
      )
      .join('  ')
      .trimEnd(),
  )
  const section = (title: string, items: string[]) =>
    items.length === 0
      ? []
      : [
          '',
          `${title} (${String(items.length)}):`,
          ...items.map(item => `  ${item}`),
        ]
  return [
    ...lines,
    ...section(
      'Stopped',
      summary.stops.map(({ source, reason }) => `${source}: ${reason}`),
    ),
    ...section(
      'Failed',
      summary.failures.map(
        ({ source, dataset, reason }) => `${source} ${dataset}: ${reason}`,
      ),
    ),
    ...section('Warnings', summary.warnings),
  ].join('\n')
}

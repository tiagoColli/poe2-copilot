import {
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
} from '@poe2/core'
import { createDb } from './client.ts'
import { setGameVersion } from './game-versions.ts'
import { describeError } from './migrate.ts'

export const usage =
  'usage: pnpm game-version:set <label> <date>\n' +
  '  <date> is YYYY-MM-DD (00:00 UTC) or an ISO timestamp with Z or an offset, e.g. 2026-12-11T19:00:00Z'

export class UsageError extends Error {
  override name = 'UsageError'
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const timestamp =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i

export function parseDate(text: string): Date {
  const iso = dateOnly.test(text)
    ? `${text}T00:00:00Z`
    : timestamp.test(text)
      ? text
      : undefined
  const time = iso === undefined ? Number.NaN : Date.parse(iso)
  if (Number.isNaN(time)) {
    throw new UsageError(`not a date with a time zone: "${text}"`)
  }
  if (!isCalendarDate(text.slice(0, 10))) {
    throw new UsageError(`not a calendar date: "${text}"`)
  }
  return new Date(time)
}

function isCalendarDate(day: string): boolean {
  const [year, month, date] = day.split('-').map(Number)
  if (year === undefined || month === undefined || date === undefined) {
    return false
  }
  return (
    new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10) === day
  )
}

export function parseSetArgs(argv: readonly string[]): {
  label: string
  releasedAt: Date
} {
  const [label, date, ...rest] = argv
  if (label === undefined || date === undefined || rest.length > 0) {
    throw new UsageError('expected a label and a date')
  }
  return { label, releasedAt: parseDate(date) }
}

export type SetGameVersionCommandOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
}

export async function runSetGameVersion({
  argv,
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
}: SetGameVersionCommandOptions): Promise<number> {
  let args: ReturnType<typeof parseSetArgs>
  try {
    args = parseSetArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const log = createLogger(loggerSettings(config), destination)
    const handle = createDb(config.DATABASE_URL)
    try {
      const { gameVersion, outcome } = await setGameVersion(
        handle.db,
        args.label,
        args.releasedAt,
        log,
      )
      log.info(
        {
          version: gameVersion.version,
          releasedAt: gameVersion.releasedAt.toISOString(),
          outcome,
        },
        'game version set',
      )
    } finally {
      await handle.close()
    }
    return 0
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}

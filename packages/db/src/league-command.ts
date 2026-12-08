import {
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
} from '@poe2/core'
import { createDb } from './client.ts'
import { parseDate, UsageError } from './game-version-command.ts'
import { setLeagueStart } from './leagues.ts'
import { describeError } from './migrate.ts'

export const usage =
  'usage: pnpm league:set-start <name> <date>\n' +
  '  <name> is the exact league name, e.g. "Forbidden Rites"\n' +
  '  <date> is YYYY-MM-DD (00:00 UTC) or an ISO timestamp with Z or an offset, e.g. 2026-09-04T20:00:00Z'

/** The database host and name of a URL, never its user or password. */
export function databaseOf(url: string | undefined): string {
  const parsed = url === undefined ? null : URL.parse(url)
  return parsed === null ? 'unknown' : `${parsed.host}${parsed.pathname}`
}

export function parseLeagueStartArgs(argv: readonly string[]): {
  name: string
  startsAt: Date
} {
  const [name, date, ...rest] = argv
  if (name === undefined || date === undefined || rest.length > 0) {
    throw new UsageError('expected a league name and a date')
  }
  return { name, startsAt: parseDate(date) }
}

export type SetLeagueStartCommandOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stderr?: (message: string) => void
}

export async function runSetLeagueStart({
  argv,
  env,
  root = findRepoRoot(),
  destination,
  stderr = console.error,
}: SetLeagueStartCommandOptions): Promise<number> {
  let args: ReturnType<typeof parseLeagueStartArgs>
  try {
    args = parseLeagueStartArgs(argv)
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
      const { league, gameVersion } = await setLeagueStart(handle.db, args)
      log.info(
        {
          name: league.name,
          startsAt: league.startsAt?.toISOString() ?? null,
          gameVersion,
          database: databaseOf(config.DATABASE_URL),
        },
        'league start set',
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

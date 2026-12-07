import { parseArgs } from 'node:util'

export const USAGE = [
  'Usage: pnpm backfill --ninja <league> [--ninja <league> …] --scout <league> [--scout <league> …]',
  '',
  'Saves the poe.ninja and poe2scout history of the named leagues into the',
  'local raw store. Running it again fetches only what is missing or failed.',
].join('\n')

export type BackfillArgs = { ninja: string[]; scout: string[] }

export type ArgsResult =
  ({ ok: true } & BackfillArgs) | { ok: false; error: string }

const unique = (values: readonly string[] | undefined) => [
  ...new Set(values ?? []),
]

export function parseBackfillArgs(argv: readonly string[]): ArgsResult {
  let values: { ninja?: string[]; scout?: string[] }
  try {
    ;({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        ninja: { type: 'string', multiple: true },
        scout: { type: 'string', multiple: true },
      },
    }))
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const ninja = unique(values.ninja)
  const scout = unique(values.scout)
  if ([...ninja, ...scout].some(league => league.trim() === '')) {
    return { ok: false, error: 'a league name is empty' }
  }
  if (ninja.length + scout.length === 0) {
    return { ok: false, error: 'name at least one league' }
  }
  return { ok: true, ninja, scout }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const CONNECTION_PARAMS = ['host', 'hostaddr', 'port']
const SHARED_PROXY_PORT = '16380'

export type DatabaseCheck = { ok: true } | { ok: false; error: string }

/** The backfill writes only to a database on this machine. */
export function checkLocalDatabase(url: string | undefined): DatabaseCheck {
  if (url === undefined || url === '') {
    return { ok: false, error: 'DATABASE_URL is not set' }
  }
  const parsed = URL.parse(url)
  if (parsed === null) {
    return { ok: false, error: 'DATABASE_URL is not a URL' }
  }
  if (CONNECTION_PARAMS.some(name => parsed.searchParams.has(name))) {
    return {
      ok: false,
      error: 'DATABASE_URL may not set host, hostaddr or port in its query',
    }
  }
  if (parsed.port === SHARED_PROXY_PORT) {
    return {
      ok: false,
      error: `DATABASE_URL port ${SHARED_PROXY_PORT} is the shared database proxy`,
    }
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    return {
      ok: false,
      error:
        'DATABASE_URL must point at a database on this machine (localhost, 127.0.0.1 or ::1)',
    }
  }
  return { ok: true }
}

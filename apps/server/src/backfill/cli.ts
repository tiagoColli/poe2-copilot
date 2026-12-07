import { basename } from 'node:path'
import {
  createFileBlobBackend,
  createLogger,
  defaultClock,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  resolveRawStoreRoot,
  type Clock,
} from '@poe2/core'
import { createRawStore, SHARED_ENV_FILE } from '@poe2/db'
import {
  errorText,
  fetchRaw,
  rawRegistry,
  type SourceAdapter,
} from '@poe2/sources'
import {
  backfillAdapters,
  poe2scoutBackfill,
  poeNinjaBackfill,
  type BackfillSourceName,
} from '@poe2/sources/backfill'
import { createRuntime as defaultCreateRuntime } from '../runtime.ts'
import { checkLocalDatabase, parseBackfillArgs, USAGE } from './args.ts'
import { envScrubber, formatReport } from './report.ts'
import { runBackfill as defaultRunBackfill } from './run.ts'

export type BackfillCliOptions = {
  env: Record<string, string | undefined>
  argv: readonly string[]
  root?: string | undefined
  stdout?: (text: string) => void
  stderr?: (text: string) => void
  destination?: Parameters<typeof createLogger>[1]
  clock?: Clock
  createRuntime?: typeof defaultCreateRuntime
  runBackfill?: typeof defaultRunBackfill
}

const adapterOf: Record<BackfillSourceName, SourceAdapter> = {
  'poe-ninja': poeNinjaBackfill,
  poe2scout: poe2scoutBackfill,
}

/** Runs the backfill from the command line and returns the exit code. */
export async function runBackfillCli({
  env,
  argv,
  root,
  stdout = console.log,
  stderr = console.error,
  destination,
  clock = defaultClock,
  createRuntime = defaultCreateRuntime,
  runBackfill = defaultRunBackfill,
}: BackfillCliOptions): Promise<number> {
  const scrub = (text: string) => envScrubber(env)(text)
  const args = parseBackfillArgs(argv)
  if (!args.ok) {
    stderr(`${args.error}\n\n${USAGE}`)
    return 1
  }
  if (basename(env.ENV_FILE ?? '') === SHARED_ENV_FILE) {
    stderr(
      `ENV_FILE=${SHARED_ENV_FILE} points at the shared database: the backfill writes only to a local one`,
    )
    return 1
  }
  let runtime: ReturnType<typeof defaultCreateRuntime> | undefined
  try {
    const repoRoot = root ?? findRepoRoot()
    loadEnvFile(env, repoRoot)
    const config = loadConfig(env)
    const local = checkLocalDatabase(config.DATABASE_URL)
    if (!local.ok) {
      stderr(local.error)
      return 1
    }
    const rawRoot = resolveRawStoreRoot(config.RAW_STORE_PATH, {
      repoRoot,
    })
    const logger = createLogger(loggerSettings(config), destination)
    runtime = createRuntime({ config, logger, adapters: backfillAdapters })
    const { http, db } = runtime
    if (db === undefined) throw new Error('the runtime has no database')
    const store = createRawStore({
      db,
      backend: createFileBlobBackend(rawRoot),
      registry: rawRegistry,
    })
    const summary = await runBackfill({
      fetch: (source, endpoint, params) =>
        fetchRaw(http, adapterOf[source], endpoint, params),
      store,
      clock,
      leagues: { ninja: args.ninja, scout: args.scout },
      log: logger,
      env,
    })
    stdout(formatReport(summary))
    return summary.exitCode
  } catch (error) {
    stderr(scrub(`backfill failed: ${errorText(error)}`))
    return 1
  } finally {
    await runtime?.close().catch((error: unknown) => {
      stderr(scrub(`closing failed: ${errorText(error)}`))
    })
  }
}

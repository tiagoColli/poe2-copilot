import { parseArgs } from 'node:util'
import {
  ConfigError,
  createFileBlobBackend,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  resolveRawStoreRoot,
  scrubEnvSecrets,
} from '@poe2/core'
import { createRawStore, createRunStore } from '@poe2/db'
import { cliRunMeta, runJobOnce, trade2Reference } from '@poe2/jobs'
import { errorText, rawRegistry } from '@poe2/sources'
import { createRuntime as defaultCreateRuntime } from './runtime.ts'
import { JOB_DB_STATEMENT_TIMEOUT_MS } from './worker.ts'

export const USAGE = 'Usage: pnpm trade2:import [--game-version <version>]'

export type Trade2ImportArgs =
  { ok: true; gameVersion?: string } | { ok: false; error: string }

export function parseTrade2ImportArgs(
  argv: readonly string[],
): Trade2ImportArgs {
  try {
    const { values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: { 'game-version': { type: 'string' } },
    })
    const version = values['game-version']
    if (version === undefined) return { ok: true }
    return version.trim() === ''
      ? { ok: false, error: 'the game version is empty' }
      : { ok: true, gameVersion: version }
  } catch (error) {
    return { ok: false, error: errorText(error) }
  }
}

export type Trade2ImportOptions = {
  env: Record<string, string | undefined>
  argv: readonly string[]
  root?: string | undefined
  stdout?: (text: string) => void
  stderr?: (text: string) => void
  destination?: Parameters<typeof createLogger>[1]
  createRuntime?: typeof defaultCreateRuntime
}

/**
 * `pnpm trade2:import`: runs the trade2-reference job once in this process,
 * with the real client, and returns the exit code. It may write to the shared
 * database: that one is filled from the laptop.
 */
export async function runTrade2Import({
  env,
  argv,
  root,
  stdout = console.log,
  stderr = console.error,
  destination,
  createRuntime = defaultCreateRuntime,
}: Trade2ImportOptions): Promise<number> {
  const args = parseTrade2ImportArgs(argv)
  if (!args.ok) {
    stderr(`${args.error}\n${USAGE}`)
    return 1
  }
  let runtime: ReturnType<typeof defaultCreateRuntime> | undefined
  try {
    const repoRoot = root ?? findRepoRoot()
    loadEnvFile(env, repoRoot)
    const config = loadConfig(env)
    const settings = loggerSettings(config)
    const logger = createLogger(settings, destination)
    runtime = createRuntime({
      config,
      logger,
      dbStatementTimeoutMs: JOB_DB_STATEMENT_TIMEOUT_MS,
    })
    const { http, sources, db } = runtime
    if (db === undefined) throw new Error('the runtime has no database')
    const rawStore = createRawStore({
      db,
      backend: createFileBlobBackend(
        resolveRawStoreRoot(config.RAW_STORE_PATH, { repoRoot }),
      ),
      registry: rawRegistry,
    })
    const result = await runJobOnce(
      trade2Reference,
      {
        http,
        sources,
        db,
        rawStore,
        runStore: createRunStore(db),
        redactor: createRedactor(settings.secrets),
      },
      {
        logger,
        data: {
          ...(args.gameVersion === undefined
            ? {}
            : { gameVersion: args.gameVersion }),
          _run: cliRunMeta(env.USER),
        },
      },
    )
    stdout(JSON.stringify(result))
    return 0
  } catch (error) {
    stderr(
      error instanceof ConfigError
        ? error.message
        : scrubEnvSecrets(env, errorText(error)),
    )
    return 1
  } finally {
    await runtime?.close().catch((error: unknown) => {
      stderr(scrubEnvSecrets(env, `closing failed: ${errorText(error)}`))
    })
  }
}

import {
  ConfigError,
  createFileBlobBackend,
  createLogger,
  createRedactor,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  parseConfig,
  rawStoreConfigSchema,
  resolveRawStoreRoot,
  scrubEnvSecrets,
} from '@poe2/core'
import { createDb, createRawStore, createRunStore, type Db } from '@poe2/db'
import { rawRegistry } from '@poe2/sources'
import type { JobContext, JobRuntime } from '../define.ts'
import { MAX_STARTED_BY_LENGTH } from '../run-meta.ts'
import { runJobOnce } from '../run.ts'
import {
  parsePasteArgs,
  PasteArgsError,
  PASTE_USAGE,
  type PasteArgs,
} from './paste-args.ts'
import { patchNotesPaste, type PasteData } from './paste-job.ts'
import { PasteRefusedError, refusePasteOverFeed } from './store.ts'

const NO_NETWORK = 'this command makes no network request'

const offline = () => Promise.reject(new Error(NO_NETWORK))

const noHttp: JobContext['http'] = {
  request: offline,
  get: offline,
  getCached: offline,
  close: () => Promise.resolve(),
}

const noSources: JobContext['sources'] = {
  fetch: offline,
  fetchRaw: offline,
  parse: () => {
    throw new Error(NO_NETWORK)
  },
}

export type OpenDb = (url: string | undefined) => {
  db: Db
  close: () => Promise<void>
}

export type AddPatchNoteOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  /** Where relative `--file` paths start; `INIT_CWD` (set by pnpm) wins. */
  cwd?: string
  now?: Date
  destination?: Parameters<typeof createLogger>[1]
  stdout?: (message: string) => void
  stderr?: (message: string) => void
  openDb?: OpenDb
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function runMeta(user: string | undefined) {
  const by = user?.slice(0, MAX_STARTED_BY_LENGTH)
  return by ? { trigger: 'cli', by } : { trigger: 'cli' }
}

function jobData(args: PasteArgs, rawHash: string): PasteData {
  return {
    rawHash,
    format: args.format,
    threadId: args.threadId,
    host: args.host,
    title: args.title,
    date: args.date.toISOString(),
    dateOnly: args.dateOnly,
    replace: args.replace,
  }
}

/** `pnpm patch-note:add`: stores a patch note from a file, in this process, with no request to any site. */
export async function runAddPatchNote({
  argv,
  env,
  root = findRepoRoot(),
  cwd = process.cwd(),
  now = new Date(),
  destination,
  stdout = console.log,
  stderr = console.error,
  openDb = url => createDb(url),
}: AddPatchNoteOptions): Promise<number> {
  let args: PasteArgs
  try {
    args = await parsePasteArgs(argv, { cwd: env.INIT_CWD ?? cwd, now })
  } catch (error) {
    if (!(error instanceof PasteArgsError)) throw error
    stderr(`${error.message}\n${PASTE_USAGE}`)
    return 1
  }

  let handle: ReturnType<OpenDb> | undefined
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const { RAW_STORE_PATH } = parseConfig(rawStoreConfigSchema, env)
    const settings = loggerSettings(config)
    const logger = createLogger(settings, destination)
    handle = openDb(config.DATABASE_URL)
    const { db } = handle

    if (!args.replace) await refusePasteOverFeed(db, args.threadId)

    const rawStore = createRawStore({
      db,
      backend: createFileBlobBackend(
        resolveRawStoreRoot(RAW_STORE_PATH, { repoRoot: root }),
      ),
      registry: rawRegistry,
    })
    const rawHash = await rawStore.put(
      'manual',
      'patch-note',
      args.label,
      args.bytes,
      {
        contentType: args.format === 'html' ? 'text/html' : 'text/markdown',
      },
    )
    const runtime: JobRuntime = {
      http: noHttp,
      sources: noSources,
      db,
      rawStore,
      runStore: createRunStore(db),
      redactor: createRedactor(settings.secrets),
    }
    const result = await runJobOnce(patchNotesPaste, runtime, {
      logger,
      data: {
        ...jobData(args, rawHash),
        _run: runMeta(env.USER),
      },
    })
    stdout(JSON.stringify(result))
    return 0
  } catch (error) {
    stderr(
      error instanceof ConfigError || error instanceof PasteRefusedError
        ? error.message
        : scrubEnvSecrets(env, errorMessage(error)),
    )
    return 1
  } finally {
    await handle?.close()
  }
}

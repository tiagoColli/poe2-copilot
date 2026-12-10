import {
  DEFAULT_MEMORY_MAX_ENTRIES,
  createHttpClient,
  createMemoryHttpCacheStore,
  createRedactor,
  scrubSecrets,
  secretKeys,
  type Config,
  type HttpClient,
  type HttpClientOptions,
  type Logger,
  type Redactor,
} from '@poe2/core'
import { createDb, createHttpCacheStore, type Db } from '@poe2/db'
import {
  createJobControl,
  jobs as shippedJobs,
  type JobControl,
  type JobList,
} from '@poe2/jobs'
import {
  adapters as defaultAdapters,
  createSources,
  sourceSettings,
  type SourceAdapter,
  type Sources,
} from '@poe2/sources'
import type { ToolSettings } from '@poe2/tools'
import { createFallbackCacheStore } from './fallback-store.ts'

/** How long the client waits for its cache store before it goes on without it. */
export const STORE_GUARD_MS = 1000
/** How long Postgres may take before the memory store answers. Half the guard. */
export const FALLBACK_TIMEOUT_MS = 500
/** How long a query may wait for a database connection. */
export const DB_CONNECT_TIMEOUT_MS = 5000
/** How long `close()` waits for the pool before it goes on without it. */
export const DB_CLOSE_TIMEOUT_MS = 5000
/** How long one statement may run before Postgres cancels it. */
export const DB_STATEMENT_TIMEOUT_MS = 15_000

export type RuntimeOptions = {
  config: Pick<
    Config,
    'HTTP_CONTACT' | 'HTTP_MAX_WAIT_MS' | 'HOSTED' | (typeof secretKeys)[number]
  > &
    Partial<Pick<Config, 'MEMORY_MAX_ENTRIES'>>
  logger: Logger
  adapters?: readonly SourceAdapter[]
  dbConnectTimeoutMs?: number
  dbCloseTimeoutMs?: number
  dbStatementTimeoutMs?: number
  /** The jobs chat tools may start. */
  jobs?: JobList
  /** Redacts the params of runs the chat tools start; defaults to every secret in `config`. */
  redactor?: Redactor
  /** The pg-boss schema chat jobs are sent to. */
  jobSchema?: string
  /** Test only: where the client sends requests. The caller closes it. */
  dispatcher?: HttpClientOptions<string>['dispatcher']
}

/** What one process shares between every tool call and every job. */
export type Runtime = {
  http: HttpClient<string>
  sources: Sources<string>
  db: Db | undefined
  /** Starts chat jobs with trigger `tool`; undefined without a database. */
  jobs: JobControl | undefined
  /** Where the response cache lives. `postgres` falls back to memory on failure. */
  cacheStore: 'postgres' | 'memory'
  /** Process settings every tool call reads, built once from the config. */
  settings: ToolSettings
  close(): Promise<void>
}

/** Runs every closer, even after one fails, then rethrows the first error. */
export async function closeAll(
  closers: readonly (() => Promise<void>)[],
): Promise<void> {
  const failures: unknown[] = []
  for (const close of closers) {
    try {
      await close()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

function poolErrorLogger(url: string, logger: Logger): (error: Error) => void {
  const scrub = scrubSecrets([url])
  return error => {
    const message = error.message || error.name
    logger.error(
      { errorName: error.name, error: scrub ? scrub(message) : message },
      'database pool error',
    )
  }
}

const TIMED_OUT = Symbol('timed out')

async function closePool(
  close: () => Promise<void>,
  timeoutMs: number,
  logger: Logger,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT)
    }, timeoutMs)
  })
  try {
    if ((await Promise.race([close(), timeout])) === TIMED_OUT) {
      logger.warn({ timeoutMs }, 'database pool close timed out')
    }
  } finally {
    clearTimeout(timer)
  }
}

export function createRuntime({
  config,
  logger,
  adapters = defaultAdapters,
  dbConnectTimeoutMs = DB_CONNECT_TIMEOUT_MS,
  dbCloseTimeoutMs = DB_CLOSE_TIMEOUT_MS,
  dbStatementTimeoutMs = DB_STATEMENT_TIMEOUT_MS,
  jobs = shippedJobs,
  redactor,
  jobSchema,
  dispatcher,
}: RuntimeOptions): Runtime {
  const hosted = config.HOSTED
  const settings = sourceSettings(
    hosted ? adapters.filter(adapter => adapter.localOnly !== true) : adapters,
  )
  const url = config.DATABASE_URL
  const handle =
    url === undefined
      ? undefined
      : createDb(url, {
          onError: poolErrorLogger(url, logger),
          connectTimeoutMs: dbConnectTimeoutMs,
          statementTimeoutMs: dbStatementTimeoutMs,
        })
  const control =
    handle === undefined
      ? undefined
      : createJobControl({
          pool: handle.pool,
          db: handle.db,
          jobs,
          redactor:
            redactor ??
            createRedactor(
              Object.fromEntries(secretKeys.map(key => [key, config[key]])),
            ),
          logger,
          trigger: 'tool',
          scope: 'chat',
          ...(jobSchema === undefined ? {} : { bossSchema: jobSchema }),
        })
  const memory = createMemoryHttpCacheStore()
  const store =
    handle === undefined
      ? memory
      : createFallbackCacheStore({
          primary: createHttpCacheStore(handle.db),
          fallback: memory,
          logger,
          timeoutMs: FALLBACK_TIMEOUT_MS,
        })
  const http = createHttpClient<string>({
    config,
    logger,
    sources: settings,
    cache: { store, storeTimeoutMs: STORE_GUARD_MS },
    ...(dispatcher === undefined ? {} : { dispatcher }),
  })
  let closing: Promise<void> | undefined
  return {
    http,
    sources: createSources(http, { hosted }),
    db: handle?.db,
    jobs: control,
    cacheStore: handle === undefined ? 'memory' : 'postgres',
    settings: {
      memoryMaxEntries: config.MEMORY_MAX_ENTRIES ?? DEFAULT_MEMORY_MAX_ENTRIES,
    },
    close: () =>
      (closing ??= closeAll([
        () => control?.close() ?? Promise.resolve(),
        () => http.close(),
        () =>
          handle === undefined
            ? Promise.resolve()
            : closePool(handle.close, dbCloseTimeoutMs, logger),
      ])),
  }
}

/**
 * Runs `run` and closes the runtime when it throws or returns a non-zero
 * code, so a start that fails leaves nothing open.
 */
export async function closeOnFailure<R extends { code: number }>(
  runtime: Pick<Runtime, 'close'>,
  run: () => Promise<R>,
): Promise<R> {
  let result: R
  try {
    result = await run()
  } catch (error) {
    await runtime.close().catch(() => undefined)
    throw error
  }
  if (result.code !== 0) await runtime.close()
  return result
}

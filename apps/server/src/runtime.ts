import {
  createHttpClient,
  createMemoryHttpCacheStore,
  scrubSecrets,
  type Config,
  type HttpClient,
  type Logger,
} from '@poe2/core'
import { createDb, createHttpCacheStore, type Db } from '@poe2/db'
import {
  adapters as defaultAdapters,
  createSources,
  sourceSettings,
  type SourceAdapter,
  type Sources,
} from '@poe2/sources'
import { createFallbackCacheStore } from './fallback-store.ts'

/** How long the client waits for its cache store before it goes on without it. */
export const STORE_GUARD_MS = 1000
/** How long Postgres may take before the memory store answers. Half the guard. */
export const FALLBACK_TIMEOUT_MS = 500

export type RuntimeOptions = {
  config: Pick<Config, 'HTTP_CONTACT' | 'HTTP_MAX_WAIT_MS' | 'DATABASE_URL'>
  logger: Logger
  adapters?: readonly SourceAdapter[]
}

/** What one process shares between every tool call and every job. */
export type Runtime = {
  http: HttpClient<string>
  sources: Sources<string>
  db: Db | undefined
  /** Where the response cache lives. `postgres` falls back to memory on failure. */
  cacheStore: 'postgres' | 'memory'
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

export function createRuntime({
  config,
  logger,
  adapters = defaultAdapters,
}: RuntimeOptions): Runtime {
  const settings = sourceSettings(adapters)
  const url = config.DATABASE_URL
  const handle =
    url === undefined
      ? undefined
      : createDb(url, { onError: poolErrorLogger(url, logger) })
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
  })
  let closing: Promise<void> | undefined
  return {
    http,
    sources: createSources(http),
    db: handle?.db,
    cacheStore: handle === undefined ? 'memory' : 'postgres',
    close: () =>
      (closing ??= closeAll([
        () => http.close(),
        () => handle?.close() ?? Promise.resolve(),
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

import type { HttpCacheStore, Logger } from '@poe2/core'

export type FallbackCacheStoreOptions = {
  primary: HttpCacheStore
  fallback: HttpCacheStore
  logger: Logger
  /** How long a call to `primary` may take before `fallback` answers it. */
  timeoutMs?: number
}

const TIMED_OUT = Symbol('timed out')

type Failure = { errorName: string; errorCode: string | number | null }

function errorCode(error: unknown, depth = 0): string | number | null {
  if (depth > 3 || error === null || typeof error !== 'object') return null
  const code = 'code' in error ? error.code : undefined
  if (typeof code === 'string' || typeof code === 'number') return code
  return 'cause' in error ? errorCode(error.cause, depth + 1) : null
}

/**
 * A store that asks `primary` first and answers from `fallback` when
 * `primary` throws, rejects or takes longer than `timeoutMs`. `primary` is
 * tried on every call. One warning is logged when it starts failing and one
 * info line when it works again; an error's message is never logged.
 */
export function createFallbackCacheStore({
  primary,
  fallback,
  logger,
  timeoutMs = 500,
}: FallbackCacheStoreOptions): HttpCacheStore {
  let failing = false

  async function call<T>(
    op: 'get' | 'put',
    first: () => Promise<T>,
    second: () => Promise<T>,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<typeof TIMED_OUT>(resolve => {
      timer = setTimeout(() => {
        resolve(TIMED_OUT)
      }, timeoutMs)
    })
    let failure: Failure
    try {
      const result = await Promise.race([
        Promise.resolve().then(first),
        timeout,
      ])
      if (result !== TIMED_OUT) {
        if (failing) {
          failing = false
          logger.info({ op }, 'http cache store recovered')
        }
        return result
      }
      failure = { errorName: 'TimeoutError', errorCode: null }
    } catch (error) {
      failure = {
        errorName: error instanceof Error ? error.name : typeof error,
        errorCode: errorCode(error),
      }
    } finally {
      clearTimeout(timer)
    }
    if (!failing) {
      failing = true
      logger.warn({ op, ...failure }, 'http cache fallback')
    }
    return second()
  }

  return {
    get: (key, now) =>
      call(
        'get',
        () => primary.get(key, now),
        () => fallback.get(key, now),
      ),
    put: (key, entry) =>
      call(
        'put',
        () => primary.put(key, entry),
        () => fallback.put(key, entry),
      ),
  }
}

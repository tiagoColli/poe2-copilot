import type { RetryHandler } from 'undici'
import { callContext, type Clock } from './context.ts'

export const MAX_RETRIES = 2

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const BACKOFF_STATUSES = new Set([502, 503, 504])
export const BACKOFF_CODES: ReadonlySet<string> = new Set([
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'UND_ERR_HEADERS_TIMEOUT',
])

function field(err: Error, name: 'code' | 'statusCode'): unknown {
  return name in err
    ? (err as unknown as Record<string, unknown>)[name]
    : undefined
}

export function backoffMs(counter: number): number {
  return Math.min(500 * 2 ** (counter - 1), 5000)
}

export function createRetryCallback({
  clock,
}: {
  clock: Clock
}): RetryHandler.RetryCallback {
  return (err, { state, opts }, cb) => {
    const code = field(err, 'code')
    if (code === 'POE2_RATE_LIMIT_WAIT') {
      cb(err)
      return
    }
    if (state.counter > MAX_RETRIES) {
      cb(err)
      return
    }
    if (!SAFE_METHODS.has(opts.method.toUpperCase())) {
      cb(err)
      return
    }

    const status = field(err, 'statusCode')
    if (status === 429) {
      if (callContext(opts)?.retryOn429 === false) cb(err)
      else cb(null)
      return
    }
    const retryable =
      (typeof status === 'number' && BACKOFF_STATUSES.has(status)) ||
      (typeof code === 'string' && BACKOFF_CODES.has(code))
    if (!retryable) {
      cb(err)
      return
    }

    const wait = backoffMs(state.counter)
    const ctx = callContext(opts)
    if (ctx !== undefined) {
      if (wait > ctx.maxWaitMs - ctx.waitedMs) {
        cb(err)
        return
      }
      ctx.waitedMs += wait
    }
    void clock.sleep(wait).then(() => {
      cb(null)
    })
  }
}

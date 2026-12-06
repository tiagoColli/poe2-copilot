import { errors, type Dispatcher } from 'undici'
import { callContext, type CallContext, type Clock } from '../context.ts'
import type { Limiter, Reserved } from '../limiter.ts'
import { DelegatingHandler, type Headers } from './delegating-handler.ts'

type Controller = Dispatcher.DispatchController

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new errors.RequestAbortedError()
}

async function sleep(
  clock: Clock,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal === undefined) return clock.sleep(ms)
  if (signal.aborted) throw abortReason(signal)
  let onAbort = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([clock.sleep(ms), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

async function acquire(
  limiter: Limiter,
  clock: Clock,
  ctx: CallContext,
): Promise<Reserved> {
  for (;;) {
    const reserved = limiter.reserve(
      ctx.source,
      ctx.endpoint,
      ctx.maxWaitMs - ctx.waitedMs,
      ctx.maxWaitMs,
    )
    if (reserved.delayMs <= 0) return reserved
    try {
      await sleep(clock, reserved.delayMs, ctx.signal)
    } catch (error) {
      limiter.release(reserved)
      throw error
    }
    ctx.waitedMs += reserved.delayMs
    if (limiter.stillValid(reserved)) return reserved
    limiter.release(reserved)
  }
}

function errorCode(error: Error): string | null {
  const code = 'code' in error ? error.code : undefined
  return typeof code === 'string' ? code : null
}

type Attempt = {
  ctx: CallContext
  limiter: Limiter
  clock: Clock
  reserved: Reserved
  startedAt: number
}

class ObservingHandler extends DelegatingHandler {
  #done = false
  #sent = false
  readonly #attempt: Attempt

  constructor(inner: Dispatcher.DispatchHandler, attempt: Attempt) {
    super(inner)
    this.#attempt = attempt
  }

  #markSent() {
    if (this.#sent) return
    this.#sent = true
    const { limiter, clock, reserved } = this.#attempt
    limiter.sent(reserved, clock.now())
  }

  #log(status: number | null, policy: string | undefined, extra = {}) {
    this.#done = true
    const { ctx, clock, startedAt } = this.#attempt
    ctx.log(status !== null && status < 400 ? 'info' : 'warn', {
      source: ctx.source,
      endpoint: ctx.endpoint,
      policy: policy ?? null,
      method: ctx.method,
      url: ctx.url,
      status,
      durationMs: clock.now() - startedAt,
      waitMs: ctx.waitedMs,
      attempt: ctx.attempt,
      ...extra,
    })
  }

  override onRequestStart(controller: Controller, context: unknown): void {
    this.#markSent()
    super.onRequestStart(controller, context)
  }

  override onResponseStart(
    controller: Controller,
    statusCode: number,
    headers: Headers,
    statusMessage?: string,
  ): void {
    this.#markSent()
    if (statusCode >= 200 && !this.#done) {
      const { ctx, limiter, clock } = this.#attempt
      const policy = limiter.observe(ctx.source, ctx.endpoint, {
        status: statusCode,
        headers,
        nowMs: clock.now(),
      })
      this.#log(statusCode, policy ?? this.#attempt.reserved.policy)
    }
    super.onResponseStart(controller, statusCode, headers, statusMessage)
  }

  override onResponseError(controller: Controller, error: Error): void {
    this.#markSent()
    if (!this.#done) {
      this.#log(null, this.#attempt.reserved.policy, {
        errorCode: errorCode(error),
      })
    }
    super.onResponseError(controller, error)
  }
}

export function rateLimitInterceptor({
  limiter,
  clock,
}: {
  limiter: Limiter
  clock: Clock
}): Dispatcher.DispatcherComposeInterceptor {
  return dispatch => (opts, handler) => {
    const ctx = callContext(opts)
    if (ctx === undefined) return dispatch(opts, handler)

    acquire(limiter, clock, ctx)
      .then(
        reserved => {
          ctx.attempt += 1
          const observing = new ObservingHandler(handler, {
            ctx,
            limiter,
            clock,
            reserved,
            startedAt: clock.now(),
          })
          try {
            dispatch(opts, observing)
          } catch (error) {
            observing.onResponseError(
              null as unknown as Controller,
              error as Error,
            )
          }
        },
        (error: unknown) => {
          const err = error instanceof Error ? error : new Error(String(error))
          ctx.log('warn', {
            source: ctx.source,
            endpoint: ctx.endpoint,
            policy: 'policy' in err ? err.policy : null,
            method: ctx.method,
            url: ctx.url,
            status: null,
            durationMs: 0,
            waitMs: ctx.waitedMs,
            attempt: ctx.attempt + 1,
            rejected: true,
            errorCode: errorCode(err),
          })
          handler.onResponseError?.(null as unknown as Controller, err)
        },
      )
      .catch((error: unknown) => {
        handler.onResponseError?.(
          null as unknown as Controller,
          error instanceof Error ? error : new Error(String(error)),
        )
      })
    return true
  }
}

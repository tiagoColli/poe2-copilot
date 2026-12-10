import { APICallError, RetryError } from 'ai'

/** There is no OpenRouter key, so no model call can be made. */
export class ModelUnavailableError extends Error {
  override name = 'ModelUnavailableError'
  constructor() {
    super('Model calls need OPENROUTER_API_KEY, and it is not set')
  }
}

/**
 * A model call that failed. It carries the provider's message and status, never
 * the request (the prompt) or the headers.
 */
export class ModelCallError extends Error {
  override name = 'ModelCallError'
  readonly status: number | undefined
  readonly retryable: boolean
  /** The `name` of the error that was not an API error, so a log says what failed without its message. */
  readonly errorName: string | undefined
  constructor(
    message: string,
    {
      status,
      retryable,
      errorName,
    }: {
      status?: number | undefined
      retryable: boolean
      errorName?: string | undefined
    },
  ) {
    super(message)
    this.status = status
    this.retryable = retryable
    this.errorName = errorName
  }
}

const ABORT_NAMES = new Set(['AbortError', 'TimeoutError', 'ResponseAborted'])

/** A stop or a timeout: what the SDK itself treats as an abort. */
export function isAbortLike(error: unknown): boolean {
  return error instanceof Error && ABORT_NAMES.has(error.name)
}

/** `ModelCallError` for a failure of the call; an abort, or an error that is already ours, is returned as it is. */
export function toModelCallError(error: unknown): unknown {
  if (
    error instanceof ModelCallError ||
    error instanceof ModelUnavailableError ||
    isAbortLike(error)
  ) {
    return error
  }
  const cause = RetryError.isInstance(error) ? error.lastError : error
  if (isAbortLike(cause)) return cause
  if (APICallError.isInstance(cause)) {
    return new ModelCallError(cause.message, {
      status: cause.statusCode,
      retryable: cause.isRetryable,
    })
  }
  return new ModelCallError('The model call failed', {
    retryable: false,
    errorName: cause instanceof Error ? cause.name : 'unknown',
  })
}

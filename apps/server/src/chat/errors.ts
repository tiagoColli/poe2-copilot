import { ModelCallError, ModelUnavailableError } from '@poe2/model'
import { APICallError, RetryError, ToolChoiceViolationError } from 'ai'

export type ErrorReason =
  | 'refused'
  | 'model_unavailable'
  | 'call_limit'
  | 'timeout'
  | 'cut_stream'
  | 'model_error'
  | 'tool_choice'

export type ClassifiedError = {
  reason: ErrorReason
  /** Safe to show to the user: fixed text, never the provider's. */
  message: string
  code?: string
}

/** Thrown by a hook, or the guard, to refuse a model call; its message is shown to the user. */
export class ModelCallRefused extends Error {
  override name = 'ModelCallRefused'
  readonly code: string | undefined
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

/** The turn already made the most model calls it may. */
export class CallLimitReached extends ModelCallRefused {
  override name = 'CallLimitReached'
  constructor(limit: number) {
    super(
      `This answer needed more than ${String(limit)} model calls, so it was stopped. Try a narrower question.`,
    )
  }
}

/** A streamed tool call whose arguments were cut off. */
export class CutToolArguments extends Error {
  override name = 'CutToolArguments'
  constructor(toolName: string) {
    super(`the arguments of a ${toolName.slice(0, 64)} call were cut off`)
  }
}

const GENERIC = 'Something went wrong with the model. Please try again.'

const UNAVAILABLE = {
  key: 'The chat is unavailable right now (our model key was refused). Please try again later.',
  credit:
    'The chat is unavailable right now (we are out of model credit). Please try again later.',
  declined:
    'The chat is unavailable right now (the provider declined the request). Please try again later.',
  busy: 'The model is busy. Please try again in a minute.',
  provider:
    'The chat had a problem at the provider. Please try again in a minute.',
} as const

function unwrap(error: unknown): unknown {
  let current = error
  while (RetryError.isInstance(current)) current = current.lastError
  return current
}

function statusOf(error: unknown): { status: number | undefined } | undefined {
  if (APICallError.isInstance(error)) return { status: error.statusCode }
  if (error instanceof ModelCallError) return { status: error.status }
  return undefined
}

function unavailable(message: string): ClassifiedError {
  return { reason: 'model_unavailable', message }
}

/** Turns anything a model call can throw into a reason and a message that is safe to show. */
export function classifyModelError(error: unknown): ClassifiedError {
  const cause = unwrap(error)
  if (cause instanceof ModelCallRefused) {
    const reason = cause instanceof CallLimitReached ? 'call_limit' : 'refused'
    return {
      reason,
      message: cause.message,
      ...(cause.code !== undefined && { code: cause.code }),
    }
  }
  if (ToolChoiceViolationError.isInstance(cause)) {
    return { reason: 'tool_choice', message: GENERIC }
  }
  if (cause instanceof ModelUnavailableError) {
    return unavailable(UNAVAILABLE.provider)
  }
  const found = statusOf(cause)
  if (found === undefined) return { reason: 'model_error', message: GENERIC }
  const { status } = found
  if (status === 401) return unavailable(UNAVAILABLE.key)
  if (status === 402) return unavailable(UNAVAILABLE.credit)
  if (status === 403) return unavailable(UNAVAILABLE.declined)
  if (status === 429) return unavailable(UNAVAILABLE.busy)
  if (status === undefined || status === 408 || status >= 500) {
    return unavailable(UNAVAILABLE.provider)
  }
  return { reason: 'model_error', message: GENERIC }
}

/** The bounded fields a log line may carry about a model error: never the request or the response. */
export function describeModelError(error: unknown): {
  name: string
  statusCode?: number
  isRetryable?: boolean
  reason: ErrorReason
} {
  const cause = unwrap(error)
  const base = {
    name: cause instanceof Error ? cause.name : typeof cause,
    reason: classifyModelError(error).reason,
  }
  if (APICallError.isInstance(cause)) {
    return {
      ...base,
      ...(cause.statusCode !== undefined && { statusCode: cause.statusCode }),
      isRetryable: cause.isRetryable,
    }
  }
  if (cause instanceof ModelCallError) {
    return {
      ...base,
      ...(cause.status !== undefined && { statusCode: cause.status }),
      isRetryable: cause.retryable,
    }
  }
  return base
}

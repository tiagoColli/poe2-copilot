import {
  HttpAuthError,
  HttpNetworkError,
  HttpStatusError,
  RateLimitWaitError,
} from '@poe2/core'
import {
  SourceRefusedError,
  SourceResponseError,
  SourceSchemaError,
} from '@poe2/sources'
import { ToolError } from './define.ts'

function message(error: unknown): string | undefined {
  if (error instanceof RateLimitWaitError) {
    const seconds = Math.max(1, Math.ceil(error.neededMs / 1000))
    return `${error.source} is rate limited: try again in ${String(seconds)} s`
  }
  if (error instanceof HttpStatusError) {
    return `${error.source} answered HTTP ${String(error.status)}`
  }
  if (error instanceof HttpAuthError) {
    return `${error.source} refused the request (HTTP ${String(error.status)})`
  }
  if (error instanceof HttpNetworkError) {
    return `${error.source} could not be reached`
  }
  if (error instanceof SourceResponseError) {
    return `${error.source} answered HTTP ${String(error.status)} (${error.endpoint})`
  }
  if (error instanceof SourceSchemaError) {
    return `${error.source} changed its response format (${error.endpoint})`
  }
  if (error instanceof SourceRefusedError) {
    return `${error.source} is not available on this server`
  }
  return undefined
}

/**
 * A source failure as a `ToolError` a caller may read, or undefined for any
 * other error. The text is built from the source name, the endpoint name, the
 * status and the wait only: never from a URL, a message or a cause.
 */
export function sourceToolError(error: unknown): ToolError | undefined {
  const text = message(error)
  return text === undefined ? undefined : new ToolError(text)
}

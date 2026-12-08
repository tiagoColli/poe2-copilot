export abstract class HttpClientError extends Error {
  abstract readonly code: string
  readonly source: string

  constructor(source: string, message: string) {
    super(message)
    this.source = source
  }
}

export class RateLimitWaitError extends HttpClientError {
  override name = 'RateLimitWaitError'
  readonly code = 'POE2_RATE_LIMIT_WAIT'
  readonly policy: string | undefined
  readonly neededMs: number
  readonly maxWaitMs: number
  /** `'429'` when the source answered HTTP 429 and the call was not retried. */
  readonly reason: 'wait' | '429'

  constructor(
    source: string,
    policy: string | undefined,
    neededMs: number,
    maxWaitMs: number,
    reason: 'wait' | '429' = 'wait',
  ) {
    super(
      source,
      reason === '429'
        ? `${source}: rate limited (HTTP 429, policy ${policy ?? 'default'}), retry in ${String(neededMs)} ms`
        : `${source}: rate limit (policy ${policy ?? 'default'}) needs a ${String(neededMs)} ms wait, more than the ${String(maxWaitMs)} ms allowed`,
    )
    this.policy = policy
    this.neededMs = neededMs
    this.maxWaitMs = maxWaitMs
    this.reason = reason
  }
}

export class HttpAuthError extends HttpClientError {
  override name = 'HttpAuthError'
  readonly code = 'POE2_HTTP_AUTH'
  readonly status: number
  readonly url: string

  constructor(source: string, status: number, url: string) {
    super(source, `${source}: HTTP ${String(status)} for ${url}`)
    this.status = status
    this.url = url
  }
}

export class HttpStatusError extends HttpClientError {
  override name = 'HttpStatusError'
  readonly code = 'POE2_HTTP_STATUS'
  readonly status: number
  readonly attempts: number
  readonly url: string

  constructor(source: string, status: number, attempts: number, url: string) {
    super(
      source,
      `${source}: HTTP ${String(status)} for ${url} after ${String(attempts)} attempts`,
    )
    this.status = status
    this.attempts = attempts
    this.url = url
  }
}

export class HttpNetworkError extends HttpClientError {
  override name = 'HttpNetworkError'
  readonly code = 'POE2_HTTP_NETWORK'
  /** The code of the underlying error, such as `ECONNREFUSED`. */
  readonly networkCode: string
  /** Query values are redacted. */
  readonly url: string

  constructor(
    source: string,
    networkCode: string,
    url: string,
    cause: unknown,
  ) {
    super(source, `${source}: network error (${networkCode}) for ${url}`)
    this.networkCode = networkCode
    this.url = url
    this.cause = cause
  }
}

export class HttpOriginError extends HttpClientError {
  override name = 'HttpOriginError'
  readonly code = 'POE2_HTTP_ORIGIN'
  /** The origin the source is pinned to. The refused URL is not kept. */
  readonly origin: string

  constructor(source: string, origin: string) {
    super(source, `${source}: request refused, the URL is not on ${origin}`)
    this.origin = origin
  }
}

export class HttpForbiddenUrlError extends HttpClientError {
  override name = 'HttpForbiddenUrlError'
  readonly code = 'POE2_HTTP_FORBIDDEN_URL'

  constructor(source: string, where?: string) {
    super(
      source,
      `${where ?? source}: request refused, the Path of Exile forum may not be fetched`,
    )
  }
}

export class HttpDeniedHostError extends HttpClientError {
  override name = 'HttpDeniedHostError'
  readonly code = 'POE2_HTTP_DENIED_HOST'
  /** The normalised host that was refused. The URL is not kept. */
  readonly host: string

  constructor(source: string, host: string, where?: string) {
    super(
      source,
      `${where ?? source}: request refused, ${host} is a links-only site`,
    )
    this.host = host
  }
}

export class HttpRequestError extends HttpClientError {
  override name = 'HttpRequestError'
  readonly code = 'POE2_HTTP_REQUEST'
}

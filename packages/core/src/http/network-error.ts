import { HttpClientError, HttpNetworkError } from './errors.ts'
import { BACKOFF_CODES } from './retry-policy.ts'
import { scrubUrl } from './url.ts'

/**
 * Error codes that mean "the source could not be reached or the connection
 * broke". `UND_ERR_REQ_RETRY` is what undici raises for a GET body cut
 * mid-stream, whatever status its failed `Range` retry got.
 */
export const NETWORK_CODES: ReadonlySet<string> = new Set([
  ...BACKOFF_CODES,
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETDOWN',
  'ENETUNREACH',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_REQ_RETRY',
])

/** The error's own code when it is a network failure. Its cause is not read. */
export function networkCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || error instanceof HttpClientError) {
    return undefined
  }
  const code = 'code' in error ? error.code : undefined
  return typeof code === 'string' && NETWORK_CODES.has(code) ? code : undefined
}

/** The error as an `HttpNetworkError` when it is a network failure, else as it is. */
export function toNetworkError(
  error: unknown,
  source: string,
  url: string | URL,
): unknown {
  const code = networkCode(error)
  return code === undefined
    ? error
    : new HttpNetworkError(source, code, scrubUrl(url), error)
}

type BodySource = { body: { bytes(): Promise<Uint8Array> } }

/** Reads a response body. A connection cut mid-body is an `HttpNetworkError`. */
export async function readBody(
  response: BodySource,
  { source, url }: { source: string; url: string | URL },
): Promise<Buffer> {
  try {
    const bytes = await response.body.bytes()
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  } catch (error) {
    throw toNetworkError(error, source, url)
  }
}

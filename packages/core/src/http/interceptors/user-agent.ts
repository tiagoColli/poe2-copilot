import type { Dispatcher } from 'undici'

type Headers = Dispatcher.DispatchOptions['headers']

function entries(headers: Headers): [string, unknown][] {
  if (headers === undefined || headers === null) return []
  if (Array.isArray(headers)) {
    const pairs: [string, unknown][] = []
    for (let i = 0; i + 1 < headers.length; i += 2) {
      pairs.push([String(headers[i]), headers[i + 1]])
    }
    return pairs
  }
  if (Symbol.iterator in headers) {
    return [...(headers as Iterable<[string, unknown]>)]
  }
  return Object.entries(headers)
}

function headerText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  throw new TypeError('header values must be strings')
}

export function withUserAgent(
  headers: Headers,
  userAgent: string,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of entries(headers)) {
    if (name.toLowerCase() === 'user-agent' || value === undefined) continue
    out[name] = Array.isArray(value)
      ? value.map(v => headerText(v))
      : headerText(value)
  }
  out['user-agent'] = userAgent
  return out
}

export function userAgentInterceptor(
  userAgent: string,
): Dispatcher.DispatcherComposeInterceptor {
  return dispatch => (opts, handler) =>
    dispatch(
      { ...opts, headers: withUserAgent(opts.headers, userAgent) },
      handler,
    )
}

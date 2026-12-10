const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

type Headers = Readonly<Record<string, string | string[] | undefined>>

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(',') : value
}

/**
 * Whether a request may change state. Safe methods always may. Others need the
 * browser to say `same-origin`, or an `Origin` equal to the public origin; an
 * `Origin` that is present must always match, and anything else is refused.
 * Better Auth checks the origin of requests with cookies only, so this guard
 * covers every route.
 */
export function isSameOriginRequest(
  method: string,
  headers: Headers,
  publicOrigin: string,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true
  const origin = single(headers.origin)
  const site = single(headers['sec-fetch-site'])
  if (origin !== undefined && origin !== publicOrigin) return false
  if (site !== undefined) return site === 'same-origin'
  return origin !== undefined
}

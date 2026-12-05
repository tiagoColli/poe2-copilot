const REDACTED = '[REDACTED]'
const THIS_MACHINE = new Set(['localhost', '127.0.0.1', '[::1]'])

/** True for an https URL, and for an http URL on this machine. */
export function isSecureUrl(url: string): boolean {
  const parsed = URL.parse(url)
  if (parsed === null) return false
  return (
    parsed.protocol === 'https:' ||
    (parsed.protocol === 'http:' && THIS_MACHINE.has(parsed.hostname))
  )
}

export function scrubUrl(url: string | URL): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return '[invalid url]'
  }
  const query = parsed.search
    .slice(1)
    .split('&')
    .filter(part => part !== '')
    .map(part => {
      const eq = part.indexOf('=')
      return eq === -1 ? REDACTED : `${part.slice(0, eq)}=${REDACTED}`
    })
    .join('&')
  return `${parsed.origin}${parsed.pathname}${query === '' ? '' : `?${query}`}`
}

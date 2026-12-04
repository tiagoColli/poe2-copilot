const REDACTED = '[REDACTED]'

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
      return eq === -1 ? part : `${part.slice(0, eq)}=${REDACTED}`
    })
    .join('&')
  return `${parsed.origin}${parsed.pathname}${query === '' ? '' : `?${query}`}`
}

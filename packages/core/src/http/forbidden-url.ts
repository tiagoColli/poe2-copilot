const GGG_HOSTS = ['pathofexile.com', 'pathofexile2.com']

function isGggHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '')
  return GGG_HOSTS.some(base => host === base || host.endsWith(`.${base}`))
}

const ASCII_ESCAPE = /%([0-7][0-9a-f])/gi
const MAX_DECODE_PASSES = 5

function decodeAscii(path: string): string {
  let current = path
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const next = current.replace(ASCII_ESCAPE, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    if (next === current) break
    current = next
  }
  return current
}

function pathSegments(pathname: string): string[] {
  const segments: string[] = []
  for (const raw of decodeAscii(pathname).split(/[/\\]/)) {
    const segment = raw
      .replace(/;.*$/s, '')
      .replace(/^[\s\0]+|[\s\0]+$/g, '')
      .toLowerCase()
    if (segment === '' || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return segments
}

/**
 * True for a URL on the Path of Exile forum (`pathofexile.com/forum` or
 * `pathofexile2.com/forum`, any subdomain). The site's terms forbid automated
 * access to it; no source may request it.
 */
export function isForbiddenUrl(url: URL | string): boolean {
  const parsed = URL.parse(url)
  if (parsed === null || !isGggHost(parsed.hostname)) return false
  return pathSegments(parsed.pathname)[0] === 'forum'
}

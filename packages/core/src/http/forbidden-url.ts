const GGG_HOSTS = ['pathofexile.com', 'pathofexile2.com']

/** Sites we link to but never fetch: their terms or robots.txt forbid it. */
export const DENIED_HOSTS = ['maxroll.gg', 'mobalytics.gg'] as const

function normalHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '')
}

function onHost(host: string, bases: readonly string[]): boolean {
  return bases.some(base => host === base || host.endsWith(`.${base}`))
}

function isGggHost(hostname: string): boolean {
  return onHost(normalHost(hostname), GGG_HOSTS)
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

/**
 * The normalised host when the URL is on a links-only site
 * (`DENIED_HOSTS`, any subdomain), else `undefined`. Scheme, port, userinfo,
 * path and query are ignored.
 */
export function deniedHostOf(url: URL | string): string | undefined {
  const parsed = URL.parse(url)
  if (parsed === null) return undefined
  const host = normalHost(parsed.hostname)
  return onHost(host, DENIED_HOSTS) ? host : undefined
}

/** True for a URL on a links-only site: we link to it, never fetch it. */
export function isDeniedHost(url: URL | string): boolean {
  return deniedHostOf(url) !== undefined
}

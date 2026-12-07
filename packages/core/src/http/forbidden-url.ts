const GGG_HOSTS = ['pathofexile.com', 'pathofexile2.com']

function isGggHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return GGG_HOSTS.some(base => host === base || host.endsWith(`.${base}`))
}

function decodedPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/**
 * True for a URL on the Path of Exile forum (`pathofexile.com/forum` or
 * `pathofexile2.com/forum`, any subdomain). The site's terms forbid automated
 * access to it; no source may request it.
 */
export function isForbiddenUrl(url: URL | string): boolean {
  const parsed = URL.parse(url)
  if (parsed === null || !isGggHost(parsed.hostname)) return false
  const first = decodedPath(parsed.pathname)
    .toLowerCase()
    .split('/')
    .find(segment => segment !== '')
  return first === 'forum'
}

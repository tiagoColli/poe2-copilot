/** Sites the model's answers and cards may link to; a subdomain needs its own entry. */
export const ALLOWED_LINKS: readonly string[] = [
  'https://poe2db.tw/',
  'https://poe.ninja/',
  'https://poe2scout.com/',
  'https://www.pathofexile.com/',
  'https://pathofexile2.com/',
  'https://www.youtube.com/',
  'https://github.com/',
]

/** True for an absolute https URL on one of the listed sites. */
export function isAllowedLink(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  return ALLOWED_LINKS.some(prefix => {
    const allowed = new URL(prefix)
    return url.origin === allowed.origin && url.href.startsWith(allowed.href)
  })
}

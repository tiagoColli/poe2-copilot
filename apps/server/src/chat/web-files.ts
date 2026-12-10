import { existsSync } from 'node:fs'
import { join } from 'node:path'
import sirv, { type RequestHandler } from 'sirv'

export type WebFiles = RequestHandler

/** Content-hashed build output never changes under its name. */
const ASSET_PREFIX = '/assets/'

/**
 * The built web app, or `undefined` when `dir` has no `index.html`. A path
 * without a file extension falls back to the page (a client route); one with an
 * extension that is not a file calls `next`.
 */
export function loadWebFiles(dir: string): WebFiles | undefined {
  if (!existsSync(join(dir, 'index.html'))) return undefined
  return sirv(dir, {
    dev: false,
    etag: true,
    single: true,
    setHeaders: (res, pathname) => {
      res.setHeader(
        'Cache-Control',
        pathname.startsWith(ASSET_PREFIX)
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      )
    },
  })
}

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { Logger } from '@poe2/core'
import { sendJson } from '../http-json.ts'
import type { WebFiles } from './web-files.ts'

/**
 * The page may load only its own scripts, styles, images and connections. The
 * build inlines nothing (see `apps/web/vite.build.test.ts`).
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ')

const READ_METHODS = 'GET, HEAD'

/** Receives every `/api` request except `/api/health`; `url` is parsed once. */
export type ApiHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) => Promise<void> | void

export type ChatServerDeps = {
  logger: Logger
  web?: WebFiles
  api?: ApiHandler
}

function isRead(req: IncomingMessage): boolean {
  return req.method === 'GET' || req.method === 'HEAD'
}

function notAllowed(res: ServerResponse): void {
  sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: READ_METHODS })
}

function notFound(res: ServerResponse): void {
  sendJson(res, 404, { error: 'not_found' })
}

function parseTarget(target: string | undefined): URL | undefined {
  if (target === undefined || !/^\/(?!\/)/.test(target)) return undefined
  return URL.parse(target, 'http://chat.invalid') ?? undefined
}

function isApi(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

async function route(
  { web, api }: ChatServerDeps,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = parseTarget(req.url)
  if (url === undefined) {
    sendJson(res, 400, { error: 'bad_request' })
  } else if (url.pathname === '/api/health') {
    if (isRead(req)) {
      sendJson(res, 200, { status: 'ok' }, { 'Cache-Control': 'no-store' })
    } else {
      notAllowed(res)
    }
  } else if (isApi(url.pathname)) {
    if (api === undefined) notFound(res)
    else await api(req, res, url)
  } else if (!isRead(req)) {
    notAllowed(res)
  } else if (web === undefined) {
    notFound(res)
  } else {
    web(req, res, () => {
      notFound(res)
    })
  }
}

/** The chat's HTTP server: the built web app and the `/api` routes. */
export function createChatServer(deps: ChatServerDeps): Server {
  return createServer((req, res) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    route(deps, req, res).catch((err: unknown) => {
      deps.logger.error({ err }, 'chat request failed')
      if (res.headersSent) res.destroy()
      else sendJson(res, 500, { error: 'internal' })
    })
  })
}

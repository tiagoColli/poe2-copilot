import type { IncomingMessage } from 'node:http'
import type { Logger } from '@poe2/core'
import { fromNodeHeaders } from 'better-auth/node'
import { sendJson } from '../http-json.ts'
import type { Authorize } from '../chat/api.ts'
import { isSameOriginRequest } from './origin.ts'
import { toApiUser } from './session.ts'

/** Better Auth buffers whole bodies: its routes take small JSON only. */
export const MAX_AUTH_BODY_BYTES = 16 * 1024

type SessionApi = {
  api: {
    getSession: (input: {
      headers: Headers
    }) => Promise<{ user: unknown } | null>
  }
}

export type GateDeps = {
  auth: SessionApi
  /** `new URL(PUBLIC_BASE_URL).origin` */
  publicOrigin: string
  logger: Logger
}

function authBodyRefusal(
  req: IncomingMessage,
): { status: number; error: string } | undefined {
  // the router and Better Auth both read the normalised path (dot segments
  // resolved), so the cap must too
  const path = URL.parse(req.url ?? '', 'http://chat.invalid')?.pathname ?? ''
  if (!path.startsWith('/api/auth/')) return undefined
  if (req.headers['transfer-encoding'] !== undefined) {
    return { status: 411, error: 'length_required' }
  }
  const length = Number(req.headers['content-length'] ?? 0)
  return length > MAX_AUTH_BODY_BYTES
    ? { status: 413, error: 'payload_too_large' }
    : undefined
}

/**
 * The `authorize` of the chat's `/api` dispatcher: the origin guard, the body
 * cap on the auth routes, then the session. The user comes from the session
 * alone, never from the request body, query or headers.
 */
export function createGate({
  auth,
  publicOrigin,
  logger,
}: GateDeps): Authorize {
  return async (req, res, access) => {
    if (!isSameOriginRequest(req.method ?? 'GET', req.headers, publicOrigin)) {
      sendJson(res, 403, { error: 'cross_origin' })
      return undefined
    }
    const refusal = authBodyRefusal(req)
    if (refusal) {
      sendJson(res, refusal.status, { error: refusal.error })
      return undefined
    }
    if (access === 'public') return undefined
    let session: { user: unknown } | null
    try {
      session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      })
    } catch (err) {
      logger.error({ err }, 'session lookup failed')
      sendJson(res, 500, { error: 'internal' })
      return undefined
    }
    const user = session ? toApiUser(session.user) : undefined
    if (user === undefined) {
      sendJson(res, 401, { error: 'unauthorized' })
      return undefined
    }
    if (access === 'admin' && user.role !== 'admin') {
      sendJson(res, 403, { error: 'forbidden' })
      return undefined
    }
    return user
  }
}

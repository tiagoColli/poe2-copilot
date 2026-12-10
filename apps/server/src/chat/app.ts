import type { Logger } from '@poe2/core'
import type { Db } from '@poe2/db'
import { toNodeHandler } from 'better-auth/node'
import { sendJson } from '../http-json.ts'
import { adminRoutes } from '../login/admin-routes.ts'
import { createGate } from '../login/gate.ts'
import {
  handleApi,
  type ApiRoute,
  type ApiUser,
  type Authorize,
} from './api.ts'
import type { ApiHandler } from './http.ts'

/** Refuses everything: the gate until a real `authorize` is supplied. */
export const denyAll: Authorize = (_req, res) => {
  sendJson(res, 401, { error: 'unauthorized' })
  return Promise.resolve(undefined)
}

type Hook = () => Promise<void> | void

export type ChatAppDeps<Data = undefined> = {
  logger: Logger
  authorize: Authorize
  routes: readonly ApiRoute<Data>[]
  context?: (user: ApiUser) => Data
  /** Run in order once the server listens (boot recovery and the like). */
  onStart?: readonly Hook[]
  /** Run in order before the server stops (draining turns and the like). */
  beforeClose?: readonly Hook[]
}

export type ChatApp = {
  /** The `/api` handler `createChatServer` takes. */
  api: ApiHandler
  onStart: () => Promise<void>
  beforeClose: () => Promise<void>
}

async function runOnce(hooks: readonly Hook[]): Promise<void> {
  for (const hook of hooks) await hook()
}

/**
 * Composes the chat's routes, gate and lifecycle hooks. Each ticket that adds
 * routes or a startup or shutdown step adds one entry to the deps.
 */
export function createChatApp<Data = undefined>({
  logger,
  authorize,
  routes,
  context,
  onStart = [],
  beforeClose = [],
}: ChatAppDeps<Data>): ChatApp {
  let started: Promise<void> | undefined
  let closed: Promise<void> | undefined
  return {
    api: handleApi({ authorize, routes, logger, ...(context && { context }) }),
    onStart: () => (started ??= runOnce(onStart)),
    beforeClose: () => (closed ??= runOnce(beforeClose)),
  }
}

/** What the chat needs from Better Auth: its handler and the session lookup. */
export type AuthLike = {
  handler: (request: Request) => Promise<Response>
  api: {
    getSession: (input: {
      headers: Headers
    }) => Promise<{ user: unknown } | null>
  }
}

export type BuildApiDeps = {
  db: Db
  auth: AuthLike
  /** `new URL(PUBLIC_BASE_URL).origin` */
  publicOrigin: string
  logger: Logger
}

/**
 * The chat's real gate and route table: the sign-in routes, then the admin
 * routes. Every later ticket adds its routes here, each with its `access`.
 */
export function buildApi({ db, auth, publicOrigin, logger }: BuildApiDeps): {
  authorize: Authorize
  routes: ApiRoute[]
} {
  const handleAuth = toNodeHandler(auth)
  const authRoute = (method: string): ApiRoute => ({
    method,
    pattern: '/api/auth/*',
    access: 'public',
    handle: ({ req, res }) => handleAuth(req, res),
  })
  return {
    authorize: createGate({ auth, publicOrigin, logger }),
    routes: [authRoute('GET'), authRoute('POST'), ...adminRoutes({ db })],
  }
}

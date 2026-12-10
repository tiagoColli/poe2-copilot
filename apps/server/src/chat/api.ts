import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Logger } from '@poe2/core'
import type { ToolUser } from '@poe2/tools'
import { ZodError } from 'zod'
import { sendJson } from '../http-json.ts'
import type { ApiHandler } from './http.ts'

/** `session` is any signed-in role; there is no default, a route must say. */
export type Access = 'public' | 'session' | 'admin'

export type ApiUser = ToolUser

export type ApiContext<Data = undefined, User = ApiUser> = {
  user: User
  /** What the `context` hook of `handleApi` built for this user. */
  data: Data
  /** Raw path groups: percent-encoded, never decoded. */
  params: Record<string, string | undefined>
  req: IncomingMessage
  res: ServerResponse
  url: URL
  logger: Logger
}

type Route<Data> = { method: string; pattern: string } & (
  | {
      access: 'public'
      handle: (
        ctx: ApiContext<Data, ApiUser | undefined>,
      ) => Promise<void> | void
    }
  | {
      access: 'session' | 'admin'
      handle: (ctx: ApiContext<Data>) => Promise<void> | void
    }
)

export type ApiRoute<Data = undefined> = Route<Data>

/**
 * Decides who may call a route of the given access. It writes the refusal
 * itself (401, 403) and returns nothing then; a public route may also get
 * nothing, with nothing written.
 */
export type Authorize = (
  req: IncomingMessage,
  res: ServerResponse,
  access: Access,
) => Promise<ApiUser | undefined>

/** An error a handler or service throws to answer with a status and a code. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly retryAfterSeconds: number | undefined

  constructor(
    status: number,
    code: string,
    options: { retryAfterSeconds?: number } = {},
  ) {
    super(code)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

export type RouteMatch<Data = undefined> =
  | {
      kind: 'match'
      route: ApiRoute<Data>
      params: Record<string, string | undefined>
    }
  | { kind: 'method_not_allowed'; allow: string }
  | { kind: 'not_found' }

const patterns = new WeakMap<object, URLPattern>()

function patternOf(route: object & { pattern: string }): URLPattern {
  let pattern = patterns.get(route)
  if (pattern === undefined) {
    pattern = new URLPattern({ pathname: route.pattern })
    patterns.set(route, pattern)
  }
  return pattern
}

/** Matching has no side effect: authorization comes first (`handleApi`). */
export function matchRoute<Data>(
  routes: readonly ApiRoute<Data>[],
  method: string,
  pathname: string,
): RouteMatch<Data> {
  const found = routes.flatMap(route => {
    const result = patternOf(route).exec({ pathname })
    return result ? [{ route, params: result.pathname.groups }] : []
  })
  const exact = found.find(candidate => candidate.route.method === method)
  if (exact) return { kind: 'match', ...exact }
  if (found.length === 0) return { kind: 'not_found' }
  return {
    kind: 'method_not_allowed',
    allow: found.map(candidate => candidate.route.method).join(', '),
  }
}

function refuse(res: ServerResponse): void {
  sendJson(res, 401, { error: 'unauthorized' })
}

function answerError(
  error: unknown,
  res: ServerResponse,
  logger: Logger,
): void {
  if (res.headersSent) {
    logger.error({ err: error }, 'api request failed after the response began')
    res.destroy()
  } else if (error instanceof ApiError) {
    sendJson(
      res,
      error.status,
      { error: error.code },
      error.retryAfterSeconds === undefined
        ? {}
        : { 'Retry-After': String(error.retryAfterSeconds) },
    )
  } else if (error instanceof ZodError) {
    sendJson(res, 400, { error: 'invalid_request', issues: error.issues })
  } else {
    logger.error({ err: error }, 'api request failed')
    sendJson(res, 500, { error: 'internal' })
  }
}

export type HandleApiOptions<Data> = {
  authorize: Authorize
  routes: readonly ApiRoute<Data>[]
  logger: Logger
  /** Builds the per-user `data` of a route context (the user's data layer). */
  context?: (user: ApiUser) => Data
}

/**
 * The `/api` dispatcher. Every request is authorized first, with the access of
 * the route it matches (`session` when none matches), so an unknown path
 * without a session is 401 and never reveals which paths exist.
 */
export function handleApi<Data = undefined>({
  authorize,
  routes,
  logger,
  context,
}: HandleApiOptions<Data>): ApiHandler {
  return async (req, res, url) => {
    try {
      const match = matchRoute(routes, req.method ?? 'GET', url.pathname)
      const access = match.kind === 'match' ? match.route.access : 'session'
      const user = await authorize(req, res, access)
      if (res.headersSent || res.writableEnded) return
      if (access !== 'public' && user === undefined) {
        refuse(res)
      } else if (match.kind === 'not_found') {
        sendJson(res, 404, { error: 'not_found' })
      } else if (match.kind === 'method_not_allowed') {
        sendJson(
          res,
          405,
          { error: 'method_not_allowed' },
          { Allow: match.allow },
        )
      } else {
        const data = (user && context ? context(user) : undefined) as Data
        await match.route.handle({
          user,
          data,
          params: match.params,
          req,
          res,
          url,
          logger,
        } as never)
      }
    } catch (error) {
      answerError(error, res, logger)
    }
  }
}

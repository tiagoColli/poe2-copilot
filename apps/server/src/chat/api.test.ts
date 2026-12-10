import type { IncomingMessage, ServerResponse } from 'node:http'
import { createLogger, loadConfig, loggerSettings } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { sendJson } from '../http-json.ts'
import {
  ApiError,
  handleApi,
  matchRoute,
  type ApiRoute,
  type Authorize,
} from './api.ts'

const member = { id: 'u1', role: 'member' } as const
const admin = { id: 'u2', role: 'admin' } as const

const ok = (res: ServerResponse) => {
  sendJson(res, 200, { ok: true })
}

const routes: ApiRoute[] = [
  {
    method: 'GET',
    pattern: '/api/things/:id',
    access: 'session',
    handle: ({ res, params }) => {
      sendJson(res, 200, { id: params.id })
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/things/:id',
    access: 'session',
    handle: ({ res }) => {
      ok(res)
    },
  },
  {
    method: 'DELETE',
    pattern: '/api/things/:id',
    access: 'session',
    handle: ({ res }) => {
      ok(res)
    },
  },
  {
    method: 'GET',
    pattern: '/api/open',
    access: 'public',
    handle: ({ res, user }) => {
      sendJson(res, 200, { user: user ?? null })
    },
  },
  {
    method: 'GET',
    pattern: '/api/admin/x',
    access: 'admin',
    handle: ({ res }) => {
      ok(res)
    },
  },
]

function fakeRes() {
  const destroy = vi.fn()
  const state: {
    status?: number
    headers?: Record<string, string>
    body?: string
    headersSent: boolean
  } = { headersSent: false }
  const res = {
    get headersSent() {
      return state.headersSent
    },
    get writableEnded() {
      return state.status !== undefined
    },
    writeHead(status: number, headers: Record<string, string>) {
      state.status = status
      state.headers = headers
      state.headersSent = true
      return this
    },
    end(body: string) {
      state.body = body
    },
    destroy,
  } as unknown as ServerResponse
  return { res, state, destroy }
}

const req = (method: string) =>
  ({ method, headers: {} }) as unknown as IncomingMessage

function logger() {
  const logs = capture()
  const config = loadConfig({
    HTTP_CONTACT: 'dev@example.com',
    NODE_ENV: 'test',
    SERVER_TOKEN: 'a'.repeat(40),
  })
  return { logs, logger: createLogger(loggerSettings(config), logs.stream) }
}

describe('matchRoute', () => {
  test('returns the route and the raw params', () => {
    const match = matchRoute(routes, 'GET', '/api/things/abc')
    expect(match).toMatchObject({ kind: 'match', params: { id: 'abc' } })
  })

  test('an unknown path is not found', () => {
    expect(matchRoute(routes, 'GET', '/api/nope')).toEqual({
      kind: 'not_found',
    })
  })

  test('a trailing slash is not found', () => {
    expect(matchRoute(routes, 'GET', '/api/things/abc/')).toEqual({
      kind: 'not_found',
    })
  })

  test('a known path with another method lists the allowed ones', () => {
    expect(matchRoute(routes, 'PUT', '/api/things/abc')).toEqual({
      kind: 'method_not_allowed',
      allow: 'GET, PATCH, DELETE',
    })
  })

  test('percent-encoded ids arrive undecoded, and an encoded dot-dot matches no route', () => {
    expect(matchRoute(routes, 'GET', '/api/things/x%20y')).toMatchObject({
      params: { id: 'x%20y' },
    })
    expect(matchRoute(routes, 'GET', '/api/things/%2e%2e')).toEqual({
      kind: 'not_found',
    })
  })
})

async function call(
  authorize: Authorize,
  method: string,
  path: string,
  options: { routes?: ApiRoute[] } = {},
) {
  const { logs, logger: log } = logger()
  const { res, state, destroy } = fakeRes()
  const handler = handleApi({
    authorize,
    routes: options.routes ?? routes,
    logger: log,
  })
  await handler(req(method), res, new URL(path, 'http://x'))
  return { state, logs, destroy }
}

const signedIn: Authorize = () => Promise.resolve(member)
const refuses: Authorize = (_req, res) => {
  sendJson(res, 401, { error: 'unauthorized' })
  return Promise.resolve(undefined)
}

describe('handleApi', () => {
  test('without a session every path is refused before matching, unknown ones too', async () => {
    for (const path of ['/api/things/abc', '/api/nope', '/api/admin/x']) {
      const { state } = await call(refuses, 'GET', path)
      expect(state.status, path).toBe(401)
    }
  })

  test('passes the access of the matched route to authorize, session for no match', async () => {
    const seen: string[] = []
    const authorize: Authorize = (_req, _res, access) => {
      seen.push(access)
      return Promise.resolve(admin)
    }
    await call(authorize, 'GET', '/api/open')
    await call(authorize, 'GET', '/api/admin/x')
    await call(authorize, 'GET', '/api/nope')
    expect(seen).toEqual(['public', 'admin', 'session'])
  })

  test('a public route runs without a user', async () => {
    const { state } = await call(
      () => Promise.resolve(undefined),
      'GET',
      '/api/open',
    )
    expect(state.status).toBe(200)
    expect(state.body).toBe('{"user":null}')
  })

  test('authorize returning nothing and writing nothing fails closed with 401', async () => {
    const { state } = await call(
      () => Promise.resolve(undefined),
      'GET',
      '/api/things/abc',
    )
    expect(state.status).toBe(401)
  })

  test('with a session an unknown path is 404 and a wrong method is 405 with Allow', async () => {
    expect((await call(signedIn, 'GET', '/api/nope')).state.status).toBe(404)
    const wrong = await call(signedIn, 'PUT', '/api/things/abc')
    expect(wrong.state.status).toBe(405)
    expect(wrong.state.headers?.Allow).toBe('GET, PATCH, DELETE')
  })

  test('runs the handler with the user, the params and the url', async () => {
    const seen: unknown[] = []
    const custom: ApiRoute[] = [
      {
        method: 'GET',
        pattern: '/api/c/:id',
        access: 'session',
        handle: ctx => {
          seen.push(ctx.user, ctx.params.id, ctx.url.search, ctx.data)
          ok(ctx.res)
        },
      },
    ]
    await call(signedIn, 'GET', '/api/c/7?q=1', { routes: custom })
    expect(seen).toEqual([member, '7', '?q=1', undefined])
  })

  test('maps ApiError to its status, code and Retry-After', async () => {
    const throwing: ApiRoute[] = [
      {
        method: 'GET',
        pattern: '/api/e',
        access: 'session',
        handle: () => {
          throw new ApiError(429, 'rate_limited', { retryAfterSeconds: 30 })
        },
      },
    ]
    const { state } = await call(signedIn, 'GET', '/api/e', {
      routes: throwing,
    })
    expect(state.status).toBe(429)
    expect(JSON.parse(state.body ?? '')).toEqual({ error: 'rate_limited' })
    expect(state.headers?.['Retry-After']).toBe('30')
  })

  test('maps a zod failure to 400 invalid_request with the issues', async () => {
    const bad: ApiRoute[] = [
      {
        method: 'GET',
        pattern: '/api/z',
        access: 'session',
        handle: () => {
          z.strictObject({ a: z.string() }).parse({ b: 1 })
        },
      },
    ]
    const { state } = await call(signedIn, 'GET', '/api/z', { routes: bad })
    expect(state.status).toBe(400)
    const body = JSON.parse(state.body ?? '') as {
      error: string
      issues: unknown[]
    }
    expect(body.error).toBe('invalid_request')
    expect(body.issues.length).toBeGreaterThan(0)
  })

  test('maps any other error to 500 and logs it with secrets redacted', async () => {
    const secret = 'a'.repeat(40)
    const broken: ApiRoute[] = [
      {
        method: 'GET',
        pattern: '/api/b',
        access: 'session',
        handle: () => {
          throw new Error(`connect failed with ${secret}`)
        },
      },
    ]
    const { state, logs } = await call(signedIn, 'GET', '/api/b', {
      routes: broken,
    })
    expect(state.status).toBe(500)
    expect(JSON.parse(state.body ?? '')).toEqual({ error: 'internal' })
    expect(logs.text()).not.toContain(secret)
    expect(logs.lines().filter(line => line.level === 50)).toHaveLength(1)
  })

  test('destroys the response when the handler fails after sending headers', async () => {
    const late: ApiRoute[] = [
      {
        method: 'GET',
        pattern: '/api/l',
        access: 'session',
        handle: ({ res }) => {
          res.writeHead(200)
          throw new Error('late')
        },
      },
    ]
    const { destroy } = await call(signedIn, 'GET', '/api/l', {
      routes: late,
    })
    expect(destroy).toHaveBeenCalled()
  })

  test('builds the handler data with the context hook', async () => {
    const seen: unknown[] = []
    const { logger: log } = logger()
    const handler = handleApi({
      authorize: signedIn,
      logger: log,
      context: user => ({ for: user.id }),
      routes: [
        {
          method: 'GET',
          pattern: '/api/d',
          access: 'session',
          handle: ({ res, data }) => {
            seen.push(data)
            ok(res)
          },
        },
      ],
    })
    await handler(req('GET'), fakeRes().res, new URL('/api/d', 'http://x'))
    expect(seen).toEqual([{ for: 'u1' }])
  })
})

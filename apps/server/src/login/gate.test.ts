import type { IncomingMessage, ServerResponse } from 'node:http'
import { createLogger } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import type { Access } from '../chat/api.ts'
import { createGate, MAX_AUTH_BODY_BYTES } from './gate.ts'

const ORIGIN = 'https://chat.example'
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

type SessionResult = { user: { id: string; role: unknown } } | null

function setup(getSession: () => Promise<SessionResult>) {
  const lookup = vi.fn(getSession)
  const authorize = createGate({
    auth: { api: { getSession: lookup } },
    publicOrigin: ORIGIN,
    logger,
  })
  return { authorize, lookup }
}

function call(
  authorize: ReturnType<typeof setup>['authorize'],
  access: Access,
  {
    method = 'GET',
    url = '/api/x',
    headers = {},
  }: { method?: string; url?: string; headers?: Record<string, string> } = {},
) {
  const written: { status?: number; body?: string } = {}
  const res = {
    writeHead(status: number) {
      written.status = status
      return this
    },
    end(text: string) {
      written.body = text
    },
  } as unknown as ServerResponse
  const req = { method, url, headers } as unknown as IncomingMessage
  return authorize(req, res, access).then(user => ({ user, written }))
}

const member = { user: { id: 'u1', role: 'member' } }
const admin = { user: { id: 'u2', role: 'admin' } }

describe('createGate', () => {
  test.each([
    ['no cookie', () => Promise.resolve(null)],
    ['a garbage cookie', () => Promise.resolve(null)],
  ])('a session route with %s is 401', async (_name, getSession) => {
    const { authorize } = setup(getSession)
    const { user, written } = await call(authorize, 'session')
    expect(user).toBeUndefined()
    expect(written.status).toBe(401)
    expect(JSON.parse(written.body ?? '')).toEqual({ error: 'unauthorized' })
  })

  test('a role outside the known roles is 401', async () => {
    const { authorize } = setup(() =>
      Promise.resolve({ user: { id: 'u1', role: 'root' } }),
    )
    expect((await call(authorize, 'session')).written.status).toBe(401)
  })

  test('a session lookup that throws is 500 and the handler never runs', async () => {
    const { authorize } = setup(() => Promise.reject(new Error('db down')))
    const { user, written } = await call(authorize, 'session')
    expect(user).toBeUndefined()
    expect(written.status).toBe(500)
  })

  test('returns the id and role only, whatever the request says', async () => {
    const { authorize } = setup(() => Promise.resolve(member))
    const { user } = await call(authorize, 'session', {
      method: 'POST',
      url: '/api/x?userId=other',
      headers: {
        'x-user-id': 'other',
        role: 'admin',
        'sec-fetch-site': 'same-origin',
      },
    })
    expect(user).toEqual({ id: 'u1', role: 'member' })
  })

  test('a member on an admin route is 403 and an admin passes', async () => {
    const asMember = setup(() => Promise.resolve(member))
    const refused = await call(asMember.authorize, 'admin')
    expect(refused.user).toBeUndefined()
    expect(refused.written.status).toBe(403)
    expect(JSON.parse(refused.written.body ?? '')).toEqual({
      error: 'forbidden',
    })
    const asAdmin = setup(() => Promise.resolve(admin))
    expect((await call(asAdmin.authorize, 'admin')).user).toEqual({
      id: 'u2',
      role: 'admin',
    })
  })

  test('a cross-origin POST is 403 before the session lookup', async () => {
    const { authorize, lookup } = setup(() => Promise.resolve(member))
    const { written } = await call(authorize, 'session', {
      method: 'POST',
      headers: {
        'sec-fetch-site': 'cross-site',
        origin: 'https://evil.example',
      },
    })
    expect(written.status).toBe(403)
    expect(JSON.parse(written.body ?? '')).toEqual({ error: 'cross_origin' })
    expect(lookup).not.toHaveBeenCalled()
  })

  test('a public route skips the session but not the origin check', async () => {
    const { authorize, lookup } = setup(() => Promise.resolve(null))
    const ok = await call(authorize, 'public')
    expect(ok.written.status).toBeUndefined()
    const cross = await call(authorize, 'public', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(cross.written.status).toBe(403)
    expect(lookup).not.toHaveBeenCalled()
  })

  test.each(['OPTIONS', 'HEAD'])(
    '%s without a session is 401',
    async method => {
      const { authorize } = setup(() => Promise.resolve(null))
      expect(
        (await call(authorize, 'session', { method })).written.status,
      ).toBe(401)
    },
  )
})

describe('the body cap on /api/auth', () => {
  const sameOrigin = { 'sec-fetch-site': 'same-origin' }

  test('a content-length over 16 KiB is 413', async () => {
    const { authorize } = setup(() => Promise.resolve(null))
    const { written } = await call(authorize, 'public', {
      method: 'POST',
      url: '/api/auth/sign-in/social',
      headers: {
        ...sameOrigin,
        'content-length': String(MAX_AUTH_BODY_BYTES + 1),
      },
    })
    expect(written.status).toBe(413)
  })

  test.each([
    '/api/x/../auth/sign-in/social',
    '/api/%2e%2e/api/auth/sign-in/social',
    '/api/./auth/sign-in/social?a=1',
  ])('a dot-segment path %s is capped like the route it reaches', async url => {
    const { authorize } = setup(() => Promise.resolve(null))
    const big = await call(authorize, 'public', {
      method: 'POST',
      url,
      headers: {
        ...sameOrigin,
        'content-length': String(MAX_AUTH_BODY_BYTES + 1),
      },
    })
    expect(big.written.status).toBe(413)
    const chunked = await call(authorize, 'public', {
      method: 'POST',
      url,
      headers: { ...sameOrigin, 'transfer-encoding': 'chunked' },
    })
    expect(chunked.written.status).toBe(411)
  })

  test('a chunked body is 411', async () => {
    const { authorize } = setup(() => Promise.resolve(null))
    const { written } = await call(authorize, 'public', {
      method: 'POST',
      url: '/api/auth/sign-in/social',
      headers: { ...sameOrigin, 'transfer-encoding': 'chunked' },
    })
    expect(written.status).toBe(411)
  })

  test('a small body passes, and other paths have no cap', async () => {
    const { authorize } = setup(() => Promise.resolve(member))
    const small = await call(authorize, 'public', {
      method: 'POST',
      url: '/api/auth/sign-in/social',
      headers: { ...sameOrigin, 'content-length': '200' },
    })
    expect(small.written.status).toBeUndefined()
    const big = await call(authorize, 'session', {
      method: 'POST',
      url: '/api/conversations',
      headers: { ...sameOrigin, 'content-length': '900000' },
    })
    expect(big.written.status).toBeUndefined()
  })
})

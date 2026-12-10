import { afterEach, describe, expect, test } from 'vitest'
import { sendJson } from '../http-json.ts'
import type { ApiRoute } from './api.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const routes: ApiRoute[] = [
  {
    method: 'GET',
    pattern: '/api/me',
    access: 'session',
    handle: ({ res, user }) => {
      sendJson(res, 200, user)
    },
  },
  {
    method: 'GET',
    pattern: '/api/admin/x',
    access: 'admin',
    handle: ({ res }) => {
      sendJson(res, 200, { ok: true })
    },
  },
]

let chat: TestChat | undefined

afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function get(path: string, headers: Record<string, string> = {}) {
  chat ??= await startTestChat({ routes })
  const response = await fetch(`${chat.url}${path}`, { headers })
  return { status: response.status, body: (await response.json()) as unknown }
}

describe('startTestChat', () => {
  test('serves /api/health and the routes on a free port', async () => {
    expect(await get('/api/health')).toEqual({
      status: 200,
      body: { status: 'ok' },
    })
    expect(chat?.port).toBeGreaterThan(0)
  })

  test('the default authorize reads the user from the test headers', async () => {
    const user = { id: 'u1', role: 'member' } as const
    expect(await get('/api/me', asUser(user))).toEqual({
      status: 200,
      body: user,
    })
  })

  test('no user header is 401, also for an unknown path', async () => {
    expect((await get('/api/me')).status).toBe(401)
    expect((await get('/api/nope')).status).toBe(401)
  })

  test('a member on an admin route is 403', async () => {
    const member = asUser({ id: 'u1', role: 'member' })
    expect((await get('/api/admin/x', member)).status).toBe(403)
    expect(
      (await get('/api/admin/x', asUser({ id: 'u2', role: 'admin' }))).status,
    ).toBe(200)
  })

  test('an injected authorize replaces the default', async () => {
    chat = await startTestChat({
      routes,
      authorize: () => Promise.resolve({ id: 'fixed', role: 'member' }),
    })
    expect((await get('/api/me')).body).toEqual({ id: 'fixed', role: 'member' })
  })

  test('close stops the server', async () => {
    const started = await startTestChat({ routes })
    await started.close()
    await expect(fetch(`${started.url}/api/health`)).rejects.toThrow()
  })
})

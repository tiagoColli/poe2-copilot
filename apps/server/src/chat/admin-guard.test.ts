import { createLogger, loadConfig } from '@poe2/core'
import type { Db } from '@poe2/db'
import { defaultSkillCatalog, createRegistry } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { afterEach, describe, expect, test } from 'vitest'
import type { ToolRuntime } from '../run-tool.ts'
import type { ApiRoute, ApiUser, Authorize } from './api.ts'
import { buildApi, type AuthLike } from './app.ts'
import { scriptedModel, testClient } from './test-model.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'
import { wireChat } from './wire.ts'

const UUID = '019e0000-0000-7000-8000-000000000000'
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const config = loadConfig({ HTTP_CONTACT: 'dev@example.com' })
const runtime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}
const auth: AuthLike = {
  handler: () => Promise.resolve(Response.json({ ok: true })),
  api: { getSession: () => Promise.resolve(null) },
}

const MEMBER: ApiUser = { id: 'member-1', role: 'member' }
const ADMIN: ApiUser = { id: 'admin-1', role: 'admin' }

/** The table the entry mounts: the sign-in and admin routes, then the chat's own. */
async function entryRoutes(): Promise<ApiRoute<never>[]> {
  const built = buildApi({
    db: {} as unknown as Db,
    auth,
    publicOrigin: 'https://chat.example',
    logger,
  })
  const chat = wireChat({
    db: {} as unknown as Db,
    config,
    logger,
    model: testClient(scriptedModel([])),
    registry: createRegistry([]),
    runtime,
    catalog: await defaultSkillCatalog(),
    system: {
      interruptStreamingMessages: () =>
        Promise.resolve({ messages: 0, toolCalls: 0 }),
    },
  })
  return [...built.routes, ...chat.routes] as ApiRoute<never>[]
}

/** The routes under /api/admin/ that are not declared admin-only. */
function openAdminRoutes(
  routes: readonly { pattern: string; access: string }[],
) {
  return routes
    .filter(route => route.pattern.startsWith('/api/admin/'))
    .filter(route => route.access !== 'admin')
    .map(route => route.pattern)
}

const concrete = (pattern: string) =>
  pattern.replace(':messageId', UUID).replace(':id', UUID).replace('*', 'x')

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

describe('every route under /api/admin is admin-only', () => {
  test('the entry table declares each of them access admin and has the admin pages routes', async () => {
    const routes = await entryRoutes()
    expect(openAdminRoutes(routes)).toEqual([])
    const patterns = routes
      .filter(route => route.pattern.startsWith('/api/admin/'))
      .map(route => `${route.method} ${route.pattern}`)
    expect(patterns).toEqual(
      expect.arrayContaining([
        'GET /api/admin/conversations',
        'GET /api/admin/conversations/:id',
        'GET /api/admin/reports',
        'GET /api/admin/reports/:id',
        'GET /api/admin/users',
        'POST /api/admin/users/:id/delete',
        'GET /api/admin/usage',
      ]),
    )
  })

  test('a probe route under /api/admin declared session is found', () => {
    expect(
      openAdminRoutes([
        { pattern: '/api/admin/probe', access: 'session' },
        { pattern: '/api/admin/ok', access: 'admin' },
        { pattern: '/api/memory', access: 'session' },
      ]),
    ).toEqual(['/api/admin/probe'])
  })

  test('a member gets 403 and the handler never runs, no session 401, an admin reaches the handler', async () => {
    const routes = await entryRoutes()
    const admin = routes.filter(route =>
      route.pattern.startsWith('/api/admin/'),
    )
    let built = 0
    chat = await startTestChat<never>({
      routes,
      context: () => {
        built += 1
        return { admin: undefined } as never
      },
    })
    const call = (route: ApiRoute<never>, user: ApiUser | undefined) =>
      fetch(`${chat?.url ?? ''}${concrete(route.pattern)}`, {
        method: route.method,
        headers: {
          ...(user ? asUser(user) : {}),
          ...(route.method === 'POST' && {
            'content-type': 'application/json',
          }),
        },
        ...(route.method === 'POST' && { body: '{}' }),
      })
    for (const route of admin) {
      const label = `${route.method} ${route.pattern}`
      built = 0
      expect((await call(route, MEMBER)).status, label).toBe(403)
      expect(built, `${label} built data for a member`).toBe(0)
      expect((await call(route, undefined)).status, label).toBe(401)
      expect(built, `${label} built data without a session`).toBe(0)
      await call(route, ADMIN)
      expect(built, `${label} did not reach its handler`).toBe(1)
    }
  })

  test('an admin demoted between two requests gets 403 on the second', async () => {
    const routes = await entryRoutes()
    let role: ApiUser['role'] = 'admin'
    const authorize: Authorize = (_req, res, access) => {
      if (access === 'admin' && role !== 'admin') {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'forbidden' }))
        return Promise.resolve(undefined)
      }
      return Promise.resolve({ id: 'admin-1', role })
    }
    chat = await startTestChat<never>({
      routes,
      authorize,
      context: () =>
        ({
          admin: {
            pageConversations: () => Promise.resolve({ items: [], next: null }),
          },
        }) as never,
    })
    const url = `${chat.url}/api/admin/conversations`
    expect((await fetch(url)).status).toBe(200)
    role = 'member'
    expect((await fetch(url)).status).toBe(403)
  })
})

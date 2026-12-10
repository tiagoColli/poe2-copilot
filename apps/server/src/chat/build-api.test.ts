import { createLogger } from '@poe2/core'
import type { Db } from '@poe2/db'
import { afterAll, describe, expect, test } from 'vitest'
import { sendJson } from '../http-json.ts'
import { buildApi, type AuthLike } from './app.ts'
import { startTestChat, type TestChat } from './test-server.ts'

const ORIGIN = 'https://chat.example'
const UUID = '019e0000-0000-7000-8000-000000000000'
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const auth: AuthLike = {
  handler: () => Promise.resolve(Response.json({ ok: true })),
  api: { getSession: () => Promise.resolve(null) },
}

const { authorize, routes } = buildApi({
  db: {} as unknown as Db,
  auth,
  publicOrigin: ORIGIN,
  logger,
})

let chat: TestChat | undefined

afterAll(async () => {
  await chat?.close()
})

function concrete(pattern: string): string {
  return pattern.replace(':id', UUID).replace('*', 'sign-in/social')
}

describe('the real route table', () => {
  test('every /api route except the auth routes requires a session', async () => {
    chat = await startTestChat({
      authorize,
      routes: [
        ...routes,
        {
          method: 'GET',
          pattern: '/api/probe',
          access: 'session',
          handle: ({ res }) => {
            sendJson(res, 200, {})
          },
        },
      ],
    })
    const headers = { 'sec-fetch-site': 'same-origin', origin: ORIGIN }
    const statuses: Record<string, number> = {}
    for (const route of [...routes, { method: 'GET', pattern: '/api/probe' }]) {
      const response = await fetch(`${chat.url}${concrete(route.pattern)}`, {
        method: route.method,
        headers,
        ...(route.method !== 'GET' &&
          route.method !== 'DELETE' && { body: '{}' }),
      })
      statuses[`${route.method} ${route.pattern}`] = response.status
    }
    for (const [name, status] of Object.entries(statuses)) {
      if (name.includes('/api/auth/')) expect(status, name).not.toBe(401)
      else expect(status, name).toBe(401)
    }
  })

  test('an unknown /api path is 401 without a session', async () => {
    chat ??= await startTestChat({ authorize, routes })
    const response = await fetch(`${chat.url}/api/zzz`)
    expect(response.status).toBe(401)
  })

  test('every route declares an access', () => {
    for (const route of routes) {
      expect(['public', 'session', 'admin']).toContain(route.access)
    }
  })
})

import {
  LastAdminDeleteError,
  SelfDeleteError,
  UserNotFoundError,
} from '@poe2/db/chat'
import { afterEach, describe, expect, test } from 'vitest'
import { adminUsersSchema } from '@poe2/shapes'
import type { ApiUser } from './api.ts'
import { adminUserRoutes, type AdminUserData } from './admin-user-routes.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const ADMIN: ApiUser = {
  id: '0195f8a0-0000-7000-8000-0000000000a1',
  role: 'admin',
}
const MEMBER = '0195f8a0-0000-7000-8000-0000000000b1'
const OTHER = '0195f8a0-0000-7000-8000-0000000000b2'

const users = [
  {
    id: ADMIN.id,
    email: 'admin@example.com',
    name: 'Admin',
    role: 'admin',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  },
  {
    id: MEMBER,
    email: 'friend@example.com',
    name: 'Friend',
    role: 'member',
    createdAt: new Date('2026-12-02T00:00:00Z'),
  },
]

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function server(options: { deleteError?: Error } = {}) {
  const deleted: string[] = []
  const stopped: [string, string | undefined][] = []
  const refused = new Set<string>()
  const events: string[] = []
  chat = await startTestChat<AdminUserData>({
    routes: adminUserRoutes({
      turns: {
        running: () => ['conv-of-friend', 'conv-of-someone-else'],
        refuseUser: id => {
          refused.add(id)
          events.push('refuse')
        },
        allowUser: id => {
          refused.delete(id)
        },
        stop: (id, reason) => {
          stopped.push([id, reason])
          events.push('stop')
          return Promise.resolve(true)
        },
      },
    }),
    context: () => ({
      admin: {
        listUsers: () => Promise.resolve(users),
        conversationIdsOf: id =>
          Promise.resolve(id === MEMBER ? ['conv-of-friend'] : []),
        deleteUser: id => {
          if (options.deleteError !== undefined)
            return Promise.reject(options.deleteError)
          deleted.push(id)
          events.push('delete')
          return Promise.resolve({} as never)
        },
      },
    }),
  })
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    user: ApiUser | null = ADMIN,
  ) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      method,
      headers: {
        ...(user === null ? {} : asUser(user)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    }
  }
  return { call, deleted, stopped, refused, events }
}

describe('admin user routes', () => {
  test('lists the users in the shared shape', async () => {
    const { call } = await server()
    const { status, body } = await call('GET', '/api/admin/users')
    expect(status).toBe(200)
    expect(adminUsersSchema.parse(body).map(u => u.email)).toEqual([
      'admin@example.com',
      'friend@example.com',
    ])
  })

  test('deletes a user only after the typed confirmation, case-insensitively, and stops only their running turns first', async () => {
    const { call, deleted, stopped } = await server()
    const wrong = await call('POST', `/api/admin/users/${MEMBER}/delete`, {
      confirmEmail: 'nobody@example.com',
    })
    expect(wrong).toEqual({
      status: 400,
      body: { error: 'confirm_email_mismatch' },
    })
    expect(deleted).toEqual([])
    const ok = await call('POST', `/api/admin/users/${MEMBER}/delete`, {
      confirmEmail: ' Friend@Example.com ',
    })
    expect(ok.status).toBe(204)
    expect(deleted).toEqual([MEMBER])
    expect(stopped).toEqual([['conv-of-friend', 'user_deleted']])
  })

  test('new turns of the user are refused before their running ones are stopped, and allowed again when the delete fails', async () => {
    const ok = await server()
    await ok.call('POST', `/api/admin/users/${MEMBER}/delete`, {
      confirmEmail: 'friend@example.com',
    })
    expect(ok.events).toEqual(['refuse', 'stop', 'delete'])
    expect(ok.refused.has(MEMBER)).toBe(true)
    await chat?.close()

    const failed = await server({ deleteError: new LastAdminDeleteError() })
    await failed.call('POST', `/api/admin/users/${MEMBER}/delete`, {
      confirmEmail: 'friend@example.com',
    })
    expect(failed.refused.has(MEMBER)).toBe(false)
  })

  test('a missing or extra body field is 400', async () => {
    const { call, deleted } = await server()
    expect(
      (await call('POST', `/api/admin/users/${MEMBER}/delete`, {})).status,
    ).toBe(400)
    expect(
      (
        await call('POST', `/api/admin/users/${MEMBER}/delete`, {
          confirmEmail: 'friend@example.com',
          extra: 1,
        })
      ).status,
    ).toBe(400)
    expect(deleted).toEqual([])
  })

  test('refuses oneself with 409, the last admin with 409, and an unknown user with 404', async () => {
    const own = await server()
    expect(
      await own.call('POST', `/api/admin/users/${ADMIN.id}/delete`, {
        confirmEmail: 'admin@example.com',
      }),
    ).toEqual({ status: 409, body: { error: 'cannot_delete_self' } })
    expect(own.deleted).toEqual([])
    await chat?.close()

    const last = await server({ deleteError: new LastAdminDeleteError() })
    expect(
      (
        await last.call('POST', `/api/admin/users/${MEMBER}/delete`, {
          confirmEmail: 'friend@example.com',
        })
      ).body,
    ).toEqual({ error: 'last_admin' })
    await chat?.close()

    const gone = await server({ deleteError: new UserNotFoundError() })
    expect(
      (
        await gone.call('POST', `/api/admin/users/${MEMBER}/delete`, {
          confirmEmail: 'friend@example.com',
        })
      ).status,
    ).toBe(404)
    await chat?.close()

    const unknown = await server()
    expect(
      (
        await unknown.call('POST', `/api/admin/users/${OTHER}/delete`, {
          confirmEmail: 'x@example.com',
        })
      ).status,
    ).toBe(404)
    await chat?.close()

    const selfError = await server({ deleteError: new SelfDeleteError() })
    expect(
      (
        await selfError.call('POST', `/api/admin/users/${MEMBER}/delete`, {
          confirmEmail: 'friend@example.com',
        })
      ).status,
    ).toBe(409)
  })

  test('a member gets 403 and no session 401', async () => {
    const { call, deleted } = await server()
    const member: ApiUser = { id: MEMBER, role: 'member' }
    expect(
      (
        await call(
          'POST',
          `/api/admin/users/${MEMBER}/delete`,
          { confirmEmail: 'friend@example.com' },
          member,
        )
      ).status,
    ).toBe(403)
    expect(
      (await call('GET', '/api/admin/users', undefined, null)).status,
    ).toBe(401)
    expect(deleted).toEqual([])
  })
})

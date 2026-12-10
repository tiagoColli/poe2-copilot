import {
  addInvite,
  createDb,
  isInvited,
  migrateDatabase,
  users,
  type DbHandle,
} from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { eq, sql } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { asUser, startTestChat, type TestChat } from '../chat/test-server.ts'
import { adminRoutes } from './admin-routes.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle
let chat: TestChat

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  chat = await startTestChat({ routes: adminRoutes({ db: handle.db }) })
})

afterAll(async () => {
  try {
    await chat.close()
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

beforeEach(async () => {
  await handle.db.execute(sql`delete from invites`)
  await handle.db.delete(users)
})

async function addUser(email: string, role: 'admin' | 'member') {
  const [user] = await handle.db
    .insert(users)
    .values({ name: email, email, role })
    .returning()
  if (!user) throw new Error('no user')
  return user
}

async function call(
  method: string,
  path: string,
  as: { id: string; role: 'admin' | 'member' },
  body?: unknown,
  contentType = 'application/json',
) {
  const response = await fetch(`${chat.url}${path}`, {
    method,
    headers: {
      ...asUser(as),
      ...(body !== undefined && { 'content-type': contentType }),
    },
    ...(body !== undefined && {
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  })
  const text = await response.text()
  return {
    status: response.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  }
}

describe('invites', () => {
  test('an admin adds, lists and removes an invite', async () => {
    const admin = await addUser('admin@x.com', 'admin')
    const as = { id: admin.id, role: 'admin' } as const
    const added = await call('POST', '/api/admin/invites', as, {
      email: ' Ana@X.com ',
    })
    expect(added.status).toBe(201)
    expect(added.json).toMatchObject({
      email: 'ana@x.com',
      invitedByUserId: admin.id,
    })
    const again = await call('POST', '/api/admin/invites', as, {
      email: 'ana@x.com',
    })
    expect(again.status).toBe(200)
    expect(again.json?.id).toBe(added.json?.id)
    const list = await fetch(`${chat.url}/api/admin/invites`, {
      headers: asUser(as),
    })
    expect(((await list.json()) as unknown[]).length).toBe(1)
    const id = String(added.json?.id)
    expect((await call('DELETE', `/api/admin/invites/${id}`, as)).status).toBe(
      204,
    )
    expect((await call('DELETE', `/api/admin/invites/${id}`, as)).status).toBe(
      404,
    )
    expect(await isInvited(handle.db, 'ana@x.com')).toBe(false)
  })

  test('refuses a bad email, a bad id and a non-JSON body', async () => {
    const admin = await addUser('admin@x.com', 'admin')
    const as = { id: admin.id, role: 'admin' } as const
    expect(
      (await call('POST', '/api/admin/invites', as, { email: 'nope' })).status,
    ).toBe(400)
    expect((await call('POST', '/api/admin/invites', as, {})).status).toBe(400)
    expect(
      (await call('DELETE', '/api/admin/invites/not-a-uuid', as)).status,
    ).toBe(400)
    expect(
      (await call('POST', '/api/admin/invites', as, '{}', 'text/plain')).status,
    ).toBe(415)
  })
})

describe('roles', () => {
  test('an admin sets a user role', async () => {
    const admin = await addUser('admin@x.com', 'admin')
    const member = await addUser('m@x.com', 'member')
    const as = { id: admin.id, role: 'admin' } as const
    const done = await call('PUT', `/api/admin/users/${member.id}/role`, as, {
      role: 'admin',
    })
    expect(done.status).toBe(200)
    expect(done.json).toEqual({
      id: member.id,
      email: 'm@x.com',
      role: 'admin',
    })
  })

  test('refuses an unknown role, an unknown user and the caller own role', async () => {
    const admin = await addUser('admin@x.com', 'admin')
    const as = { id: admin.id, role: 'admin' } as const
    expect(
      (
        await call('PUT', `/api/admin/users/${admin.id}/role`, as, {
          role: 'root',
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await call('PUT', `/api/admin/users/${admin.id}/role`, as, {
          role: 'member',
        })
      ).json,
    ).toEqual({ error: 'cannot_change_own_role' })
    expect(
      (
        await call(
          'PUT',
          '/api/admin/users/019e0000-0000-7000-8000-000000000000/role',
          as,
          { role: 'member' },
        )
      ).status,
    ).toBe(404)
  })

  test('the last admin is locked: the second of two sequential demotions is 409 last_admin', async () => {
    const first = await addUser('a@x.com', 'admin')
    const second = await addUser('b@x.com', 'admin')
    const asFirst = { id: first.id, role: 'admin' } as const
    const asSecond = { id: second.id, role: 'admin' } as const
    expect(
      (
        await call('PUT', `/api/admin/users/${second.id}/role`, asFirst, {
          role: 'member',
        })
      ).status,
    ).toBe(200)
    const refused = await call(
      'PUT',
      `/api/admin/users/${first.id}/role`,
      asSecond,
      { role: 'member' },
    )
    expect(refused.status).toBe(409)
    expect(refused.json).toEqual({ error: 'last_admin' })
    const [row] = await handle.db
      .select()
      .from(users)
      .where(eq(users.id, first.id))
    expect(row?.role).toBe('admin')
  })

  test('two admins demoting each other leave one admin', async () => {
    const a = await addUser('a@x.com', 'admin')
    const b = await addUser('b@x.com', 'admin')
    const results = await Promise.all([
      call(
        'PUT',
        `/api/admin/users/${b.id}/role`,
        { id: a.id, role: 'admin' },
        { role: 'member' },
      ),
      call(
        'PUT',
        `/api/admin/users/${a.id}/role`,
        { id: b.id, role: 'admin' },
        { role: 'member' },
      ),
    ])
    const statuses = results.map(result => result.status).sort()
    expect(statuses[0]).toBe(200)
    expect(statuses[1]).toBe(409)
    const admins = await handle.db
      .select()
      .from(users)
      .where(eq(users.role, 'admin'))
    expect(admins).toHaveLength(1)
  })
})

describe('access', () => {
  test('a member gets 403 on every admin route and nothing changes', async () => {
    const member = await addUser('m@x.com', 'member')
    const as = { id: member.id, role: 'member' } as const
    const { invite } = await addInvite(handle.db, { email: 'ana@x.com' })
    const calls = await Promise.all([
      call('POST', '/api/admin/invites', as, { email: 'x@x.com' }),
      call('GET', '/api/admin/invites', as),
      call('DELETE', `/api/admin/invites/${invite.id}`, as),
      call('PUT', `/api/admin/users/${member.id}/role`, as, { role: 'admin' }),
    ])
    expect(calls.map(result => result.status)).toEqual([403, 403, 403, 403])
    expect(await isInvited(handle.db, 'ana@x.com')).toBe(true)
    expect(await isInvited(handle.db, 'x@x.com')).toBe(false)
    const [row] = await handle.db
      .select()
      .from(users)
      .where(eq(users.id, member.id))
    expect(row?.role).toBe('member')
  })
})

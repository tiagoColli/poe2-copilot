import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  createDb,
  addInvite,
  deleteUserAndInvite,
  accounts,
  sessions,
  users,
  migrateDatabase,
  type DbHandle,
} from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { toNodeHandler } from 'better-auth/node'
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
import {
  googleProfile,
  createTestAuth,
  TEST_AUTH_SECRET,
  TEST_BASE_URL,
  TEST_FIRST_ADMIN,
  TEST_GOOGLE_SECRET,
  type TestAuth,
} from './testing.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

let scratch: ScratchDatabase | undefined
let handle: DbHandle
let test_: TestAuth

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  test_ = createTestAuth({ db: handle.db })
})

afterAll(async () => {
  try {
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

beforeEach(async () => {
  const { db } = handle
  await db.delete(sessions)
  await db.delete(accounts)
  await db.delete(users)
  await db.execute(sql`delete from invites`)
})

async function body(response: Response): Promise<{ code?: string }> {
  return (await response.json()) as { code?: string }
}

async function rowCounts() {
  const { db } = handle
  const [u, a, s] = await Promise.all([
    db.select().from(users),
    db.select().from(accounts),
    db.select().from(sessions),
  ])
  return { users: u.length, accounts: a.length, sessions: s.length }
}

describe('Better Auth on node:http with our tables', () => {
  test('runs on node:http with our tables and database-made ids', async () => {
    const handler = toNodeHandler(test_.auth)
    const server = createServer((req, res) => {
      handler(req, res).catch(() => res.destroy())
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      const ok = await fetch(`http://127.0.0.1:${String(port)}/api/auth/ok`)
      expect(ok.status).toBe(200)
    } finally {
      server.close()
    }
    await addInvite(handle.db, { email: 'ana@x.com' })
    const response = await test_.signIn(googleProfile({ email: 'ana@x.com' }))
    expect(response.status).toBe(200)
    const [user] = await handle.db.select().from(users)
    const [account] = await handle.db.select().from(accounts)
    const [session] = await handle.db.select().from(sessions)
    expect(user?.id).toMatch(UUID_V7)
    expect(account?.id).toMatch(UUID_V7)
    expect(session?.id).toMatch(UUID_V7)
    expect(user?.role).toBe('member')
  })
})

describe('who may sign in', () => {
  test('an invited email creates a member', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    const response = await test_.signIn(googleProfile({ email: 'Ana@X.com' }))
    expect(response.status).toBe(200)
    const [user] = await handle.db.select().from(users)
    expect(user).toMatchObject({ email: 'ana@x.com', role: 'member' })
  })

  test('an email not on the list creates no user and answers not_invited', async () => {
    const response = await test_.signIn(googleProfile({ email: 'eve@x.com' }))
    expect(response.status).toBe(403)
    expect((await body(response)).code).toBe('not_invited')
    expect(await rowCounts()).toEqual({ users: 0, accounts: 0, sessions: 0 })
  })

  test('the first admin passes with an empty list and becomes admin, in any case', async () => {
    const response = await test_.signIn(
      googleProfile({ email: TEST_FIRST_ADMIN.toUpperCase() }),
    )
    expect(response.status).toBe(200)
    const [user] = await handle.db.select().from(users)
    expect(user?.role).toBe('admin')
  })

  test('an unverified email is refused, also for the first admin', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    for (const email of ['ana@x.com', TEST_FIRST_ADMIN]) {
      const response = await test_.signIn(
        googleProfile({ email, email_verified: false }),
      )
      expect(response.status).toBe(403)
      expect((await body(response)).code).toBe('email_verified_required')
    }
    expect(await rowCounts()).toEqual({ users: 0, accounts: 0, sessions: 0 })
  })

  test('an existing user whose invite was removed still signs in', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    expect(
      (await test_.signIn(googleProfile({ email: 'ana@x.com' }))).status,
    ).toBe(200)
    await handle.db.execute(sql`delete from invites`)
    expect(
      (await test_.signIn(googleProfile({ email: 'ana@x.com' }))).status,
    ).toBe(200)
  })

  test('a plus alias and a dotted address are different strings and are refused', async () => {
    await addInvite(handle.db, { email: 'ab@gmail.com' })
    for (const email of ['a.b@gmail.com', 'ab+x@gmail.com']) {
      expect((await test_.signIn(googleProfile({ email }))).status).toBe(403)
    }
  })

  test('removing the person removes the account, and signing in again needs an invite', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    await test_.signIn(googleProfile({ email: 'ana@x.com' }))
    await deleteUserAndInvite(handle.db, 'ana@x.com')
    expect(
      (await test_.signIn(googleProfile({ email: 'ana@x.com' }))).status,
    ).toBe(403)
  })

  test('social sign-in cannot set the role through additionalData', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    const response = await test_.auth.handler(
      new Request(`${TEST_BASE_URL}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: TEST_BASE_URL },
        body: JSON.stringify({
          provider: 'google',
          idToken: { token: 'fake' },
          additionalData: { role: 'admin' },
        }),
      }),
    )
    await test_.signIn(googleProfile({ email: 'ana@x.com' }))
    expect(response.status).toBeLessThan(500)
    const rows = await handle.db.select().from(users)
    expect(rows.every(user => user.role === 'member')).toBe(true)
  })

  test('a forced failure logs no secret value', async () => {
    const logs = capture()
    const logger = createLogger(
      {
        level: 'info',
        nodeEnv: 'test',
        secrets: {
          GOOGLE_CLIENT_SECRET: TEST_GOOGLE_SECRET,
          AUTH_SECRET: TEST_AUTH_SECRET,
        },
      },
      logs.stream,
    )
    const noisy = createTestAuth({ db: handle.db, logger })
    await noisy.signIn(googleProfile({ email: 'eve@x.com' }))
    expect(logs.text()).not.toContain(TEST_GOOGLE_SECRET)
    expect(logs.text()).not.toContain(TEST_AUTH_SECRET)
  })
})

describe('session lifecycle', () => {
  async function signedIn(email = 'ana@x.com') {
    return test_.signInAs({ email })
  }

  test('sends an HttpOnly SameSite=Lax cookie, Secure on an https base URL', async () => {
    await addInvite(handle.db, { email: 'ana@x.com' })
    const response = await test_.signIn(googleProfile({ email: 'ana@x.com' }))
    const cookies = response.headers.getSetCookie().join('\n')
    expect(cookies).toMatch(/HttpOnly/i)
    expect(cookies).toMatch(/SameSite=Lax/i)
    expect(cookies).toMatch(/Secure/i)
    expect(cookies).toContain('__Secure-')
  })

  test('an http base URL sends no Secure cookie', async () => {
    const dev = createTestAuth({
      db: handle.db,
      env: { PUBLIC_BASE_URL: 'http://localhost:5173' },
    })
    await addInvite(handle.db, { email: 'dev@x.com' })
    const response = await dev.signIn(googleProfile({ email: 'dev@x.com' }))
    expect(response.headers.getSetCookie().join('\n')).not.toMatch(/Secure/i)
  })

  test('stores the session in sessions and getSession returns the user', async () => {
    const { headers } = await signedIn()
    const session = await test_.auth.api.getSession({
      headers: new Headers(headers),
    })
    const [user] = await handle.db.select().from(users)
    expect(session?.user.id).toBe(user?.id)
    expect(await handle.db.select().from(sessions)).toHaveLength(1)
  })

  test('use after a day does not move expires_at', async () => {
    const { headers } = await signedIn()
    const [before] = await handle.db.select().from(sessions)
    await handle.db
      .update(sessions)
      .set({ updatedAt: new Date(Date.now() - 26 * 3600 * 1000) })
    await test_.auth.api.getSession({ headers: new Headers(headers) })
    const [after] = await handle.db.select().from(sessions)
    expect(after?.expiresAt.getTime()).toBe(before?.expiresAt.getTime())
  })

  test('sign out deletes the session and the old cookie is refused', async () => {
    const { headers } = await signedIn()
    const out = await test_.auth.handler(
      new Request(`${TEST_BASE_URL}/api/auth/sign-out`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(out.status).toBe(200)
    expect(await handle.db.select().from(sessions)).toEqual([])
    expect(
      await test_.auth.api.getSession({ headers: new Headers(headers) }),
    ).toBeNull()
  })

  test('an expired session is refused', async () => {
    const { headers } = await signedIn()
    await handle.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
    expect(
      await test_.auth.api.getSession({ headers: new Headers(headers) }),
    ).toBeNull()
  })

  test('deleting the user deletes the session', async () => {
    await signedIn()
    await handle.db.delete(users)
    expect(await handle.db.select().from(sessions)).toEqual([])
  })

  test('a role change shows on the next getSession', async () => {
    const { headers } = await signedIn()
    await handle.db
      .update(users)
      .set({ role: 'admin' })
      .where(eq(users.email, 'ana@x.com'))
    const session = await test_.auth.api.getSession({
      headers: new Headers(headers),
    })
    expect((session?.user as { role?: string } | undefined)?.role).toBe('admin')
  })

  test('a member cannot set the role through update-user', async () => {
    const { headers } = await signedIn()
    const response = await test_.auth.handler(
      new Request(`${TEST_BASE_URL}/api/auth/update-user`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'admin' }),
      }),
    )
    expect(response.status).toBe(400)
    const [user] = await handle.db.select().from(users)
    expect(user?.role).toBe('member')
  })
})

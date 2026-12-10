import {
  addInvite,
  createDb,
  isInvited,
  migrateDatabase,
  sessions,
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
  MockAgent,
  getGlobalDispatcher,
  setGlobalDispatcher,
  type Dispatcher,
} from 'undici'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { buildApi } from '../chat/app.ts'
import { startTestChat, type TestChat } from '../chat/test-server.ts'
import { sendJson } from '../http-json.ts'
import {
  createTestAuth,
  googleProfile,
  TEST_BASE_URL,
  TEST_FIRST_ADMIN,
  type TestAuth,
} from './testing.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle
let login: TestAuth
let chat: TestChat

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
  login = createTestAuth({ db: handle.db })
  const api = buildApi({
    db: handle.db,
    auth: login.auth,
    publicOrigin: new URL(TEST_BASE_URL).origin,
    logger: login.logger,
  })
  chat = await startTestChat({
    authorize: api.authorize,
    routes: [
      ...api.routes,
      {
        method: 'GET',
        pattern: '/api/whoami',
        access: 'session',
        handle: ({ res, user }) => {
          sendJson(res, 200, user)
        },
      },
    ],
  })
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
  await handle.db.execute(sql`delete from sessions`)
  await handle.db.execute(sql`delete from accounts`)
  await handle.db.execute(sql`delete from users`)
  await handle.db.execute(sql`delete from invites`)
})

const sameOrigin = { 'sec-fetch-site': 'same-origin' }

function get(path: string, headers: Record<string, string> = {}) {
  return fetch(`${chat.url}${path}`, { headers: { ...sameOrigin, ...headers } })
}

function post(path: string, headers: Record<string, string>, body: unknown) {
  return fetch(`${chat.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...sameOrigin, ...headers },
    body: JSON.stringify(body),
  })
}

describe('login end to end', () => {
  test('an invited user signs in and reaches a session route with their id and role', async () => {
    const { headers } = await login.signInAs({ email: 'ana@x.com' })
    const response = await get('/api/whoami', headers)
    expect(response.status).toBe(200)
    const [user] = await handle.db.select().from(users)
    expect(await response.json()).toEqual({ id: user?.id, role: 'member' })
  })

  test('a user that is not invited gets no cookie and no user', async () => {
    const response = await login.signIn(googleProfile({ email: 'eve@x.com' }))
    expect(response.status).toBe(403)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await handle.db.select().from(users)).toEqual([])
  })

  test('the first admin adds an invite and demotes a member over HTTP, and the member is refused', async () => {
    const admin = await login.signInAs({
      email: TEST_FIRST_ADMIN,
      role: 'admin',
    })
    const member = await login.signInAs({ email: 'm@x.com' })
    expect(
      (await post('/api/admin/invites', admin.headers, { email: 'new@x.com' }))
        .status,
    ).toBe(201)
    expect(await isInvited(handle.db, 'new@x.com')).toBe(true)
    expect((await get('/api/admin/invites', member.headers)).status).toBe(403)
    const [row] = await handle.db
      .select()
      .from(users)
      .where(eq(users.email, 'm@x.com'))
    const promoted = await fetch(
      `${chat.url}/api/admin/users/${row?.id ?? ''}/role`,
      {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          ...sameOrigin,
          ...admin.headers,
        },
        body: JSON.stringify({ role: 'admin' }),
      },
    )
    expect(promoted.status).toBe(200)
  })

  test('sign out, then the cookie is refused', async () => {
    const { headers } = await login.signInAs({ email: 'ana@x.com' })
    expect((await post('/api/auth/sign-out', headers, {})).status).toBe(200)
    expect((await get('/api/whoami', headers)).status).toBe(401)
  })

  test('an expired session row is refused', async () => {
    const { headers } = await login.signInAs({ email: 'ana@x.com' })
    await handle.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await get('/api/whoami', headers)).status).toBe(401)
  })

  test('a cross-origin POST with a valid cookie is refused and changes nothing', async () => {
    const admin = await login.signInAs({
      email: TEST_FIRST_ADMIN,
      role: 'admin',
    })
    const response = await fetch(`${chat.url}/api/admin/invites`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: admin.cookie,
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      },
      body: JSON.stringify({ email: 'evil@x.com' }),
    })
    expect(response.status).toBe(403)
    expect(await isInvited(handle.db, 'evil@x.com')).toBe(false)
  })

  test('a dotted Gmail address is refused when the invite has no dot', async () => {
    await addInvite(handle.db, { email: 'ab@gmail.com' })
    expect(
      (await login.signIn(googleProfile({ email: 'a.b@gmail.com' }))).status,
    ).toBe(403)
  })
})

describe('the Google callback flow', () => {
  let original: Dispatcher
  let agent: MockAgent

  beforeEach(() => {
    original = getGlobalDispatcher()
    agent = new MockAgent()
    agent.disableNetConnect()
    agent.enableNetConnect(/127\.0\.0\.1|localhost/)
    agent
      .get('https://oauth2.googleapis.com')
      .intercept({ path: '/token', method: 'POST' })
      .reply(200, {
        access_token: 'a',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: 'x',
      })
    setGlobalDispatcher(agent)
  })

  afterEach(async () => {
    setGlobalDispatcher(original)
    await agent.close()
  })

  async function callback(email: string) {
    const auth = createTestAuth({ db: handle.db })
    const start = await auth.auth.handler(
      new Request(`${TEST_BASE_URL}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: TEST_BASE_URL },
        body: JSON.stringify({
          provider: 'google',
          callbackURL: '/',
          errorCallbackURL: '/sign-in',
        }),
      }),
    )
    const { url } = (await start.json()) as { url: string }
    const state = new URL(url).searchParams.get('state') ?? ''
    const cookie = start.headers
      .getSetCookie()
      .map(value => value.split(';')[0] ?? '')
      .join('; ')
    await auth.signIn(googleProfile({ email }))
    await handle.db.execute(sql`delete from sessions`)
    return auth.auth.handler(
      new Request(
        `${TEST_BASE_URL}/api/auth/callback/google?code=c&state=${state}`,
        {
          headers: { cookie },
          redirect: 'manual',
        },
      ),
    )
  }

  test('redirects an uninvited email to the error URL with not_invited', async () => {
    const response = await callback('eve@x.com')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toContain('error=not_invited')
  })
})

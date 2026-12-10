import { createLogger, loadConfig, type Config, type Logger } from '@poe2/core'
import { addInvite, users, type Db } from '@poe2/db'
import type { GoogleProfile } from 'better-auth/social-providers'
import { eq } from 'drizzle-orm'
import { createAuth, type Auth } from './auth.ts'

export const TEST_BASE_URL = 'https://chat.test'
export const TEST_FIRST_ADMIN = 'owner@example.com'
export const TEST_GOOGLE_SECRET = 'google-client-secret-4c1e'
export const TEST_AUTH_SECRET = 'auth-secret-0123456789abcdef-0123456789'

/** The login keys of a test chat; a test overrides what it needs. */
export function loginEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    HTTP_CONTACT: 'dev@example.com',
    NODE_ENV: 'test',
    GOOGLE_CLIENT_ID: 'client-id.apps.test',
    GOOGLE_CLIENT_SECRET: TEST_GOOGLE_SECRET,
    AUTH_SECRET: TEST_AUTH_SECRET,
    PUBLIC_BASE_URL: TEST_BASE_URL,
    FIRST_ADMIN_EMAIL: TEST_FIRST_ADMIN,
    ...overrides,
  }
}

/** A Google profile with plausible values; a test overrides what it needs. */
export function googleProfile(
  overrides: Partial<GoogleProfile> & { email: string },
): GoogleProfile {
  const now = Math.floor(Date.now() / 1000)
  return {
    aud: 'client-id.apps.test',
    azp: 'client-id.apps.test',
    email_verified: true,
    exp: now + 3600,
    family_name: 'Tester',
    given_name: 'Test',
    iat: now,
    iss: 'https://accounts.google.com',
    name: 'Test Tester',
    picture: 'https://example.invalid/p.png',
    sub: `sub-${overrides.email}`,
    ...overrides,
  }
}

export type SignedIn = {
  cookie: string
  /** Headers that pass the gate and the origin guard. */
  headers: Record<string, string>
}

export type TestAuth = {
  auth: Auth
  config: Readonly<Config>
  logger: Logger
  /** Signs in with the fake Google profile; the response of the sign-in call. */
  signIn: (profile: GoogleProfile) => Promise<Response>
  /** Invites the email, signs in, and returns the session cookie. */
  signInAs: (input: {
    email: string
    role?: 'admin' | 'member'
  }) => Promise<SignedIn>
}

function cookieOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map(cookie => cookie.split(';')[0] ?? '')
    .join('; ')
}

/**
 * Better Auth on a real database with Google replaced by a fake profile, so a
 * test signs in with no network.
 */
export function createTestAuth({
  db,
  env = {},
  logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
}: {
  db: Db
  env?: Record<string, string>
  logger?: Logger
}): TestAuth {
  const config = loadConfig(loginEnv(env))
  const base = config.PUBLIC_BASE_URL ?? TEST_BASE_URL
  let current: GoogleProfile | undefined
  const auth = createAuth({
    config,
    db,
    logger,
    // every sign-in of a test comes from one address; auth.test.ts proves the limit
    disableRateLimit: true,
    googleOverrides: {
      verifyIdToken: () => Promise.resolve(true),
      getUserInfo: () => {
        const profile = current
        if (!profile) return Promise.resolve(null)
        return Promise.resolve({
          user: {
            email: profile.email,
            name: profile.name,
            emailVerified: profile.email_verified,
            image: profile.picture,
          },
          data: profile,
        })
      },
    },
  })
  const signIn = async (profile: GoogleProfile) => {
    current = profile
    return auth.handler(
      new Request(`${base}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({
          provider: 'google',
          idToken: { token: 'fake-id-token' },
        }),
      }),
    )
  }
  const signInAs: TestAuth['signInAs'] = async ({ email, role = 'member' }) => {
    await addInvite(db, { email })
    const response = await signIn(googleProfile({ email }))
    if (!response.ok)
      throw new Error(`test sign-in failed: ${String(response.status)}`)
    if (role === 'admin') {
      await db
        .update(users)
        .set({ role })
        .where(eq(users.email, email.toLowerCase()))
    }
    const cookie = cookieOf(response)
    return { cookie, headers: { cookie, origin: base } }
  }
  return { auth, config, logger, signIn, signInAs }
}

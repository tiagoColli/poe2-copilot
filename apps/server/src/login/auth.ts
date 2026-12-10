import { requireConfigKeys, type Config, type Logger } from '@poe2/core'
import { isInvited, normaliseEmail, type Db } from '@poe2/db'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import type { GoogleOptions } from 'better-auth/social-providers'

const SESSION_SECONDS = 7 * 24 * 60 * 60

/** The Google provider options a test may replace (never set in production). */
type GoogleOverrides = Pick<GoogleOptions, 'verifyIdToken' | 'getUserInfo'>

export type AuthDeps = {
  config: Readonly<Config>
  db: Db
  logger: Logger
  googleOverrides?: GoogleOverrides
  /** For tests that sign in many times in a minute (never set in production). */
  disableRateLimit?: boolean
}

const LOGIN_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'AUTH_SECRET',
  'PUBLIC_BASE_URL',
  'FIRST_ADMIN_EMAIL',
] as const

/**
 * Better Auth with Google sign-in, an invite list and our own tables. A pure
 * factory: it reads no environment and starts no server.
 */
export function createAuth({
  config,
  db,
  logger,
  googleOverrides,
  disableRateLimit = false,
}: AuthDeps) {
  const keys = requireConfigKeys(config, LOGIN_KEYS)
  const firstAdmin = normaliseEmail(keys.FIRST_ADMIN_EMAIL)
  const isFirstAdmin = (email: string) => normaliseEmail(email) === firstAdmin

  return betterAuth({
    baseURL: keys.PUBLIC_BASE_URL,
    secret: keys.AUTH_SECRET,
    database: drizzleAdapter(db, { provider: 'pg', usePlural: true }),
    telemetry: { enabled: false },
    logger: {
      level: 'warn',
      log: (level, message, ...args) => {
        const errors = args.flatMap(arg =>
          arg instanceof Error ? [arg.name] : [],
        )
        logger[level]({ errors }, `auth: ${message}`)
      },
    },
    socialProviders: {
      google: {
        clientId: keys.GOOGLE_CLIENT_ID,
        clientSecret: keys.GOOGLE_CLIENT_SECRET,
        ...googleOverrides,
      },
    },
    account: { encryptOAuthTokens: true },
    session: { expiresIn: SESSION_SECONDS, disableSessionRefresh: true },
    advanced: {
      database: { generateId: false },
      // Fly's proxy sets this header and replaces a client's value; the
      // forwarded-for chain is client-controlled and is not the limiter's key
      ipAddress: { ipAddressHeaders: ['fly-client-ip'] },
    },
    rateLimit: {
      enabled: !disableRateLimit,
      storage: 'memory',
      window: 60,
      max: 100,
      customRules: { '/sign-in/social': { window: 60, max: 10 } },
    },
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          input: false,
          defaultValue: 'member',
        },
      },
      validateUserInfo: async ({ user, source }) => {
        if (source.action !== 'create-user') return
        const email = typeof user.email === 'string' ? user.email : ''
        if (user.emailVerified !== true) {
          return {
            error: 'email_verified_required',
            errorDescription: 'The Google email is not verified',
          }
        }
        if (isFirstAdmin(email) || (await isInvited(db, email))) return
        return {
          error: 'not_invited',
          errorDescription: 'Not on the invite list',
        }
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: user =>
            Promise.resolve({
              data: {
                role: isFirstAdmin(user.email) ? 'admin' : 'member',
              },
            }),
        },
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>

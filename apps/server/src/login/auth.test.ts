import { ConfigError, createLogger, loadConfig } from '@poe2/core'
import { createDb } from '@poe2/db'
import { describe, expect, test } from 'vitest'
import { createAuth } from './auth.ts'
import { loginEnv } from './testing.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

describe('createAuth', () => {
  test('builds from config alone and answers /api/auth/ok without a database', async () => {
    const handle = createDb('postgres://u:p@127.0.0.1:1/none')
    try {
      const auth = createAuth({
        config: loadConfig(loginEnv()),
        db: handle.db,
        logger,
      })
      const response = await auth.handler(
        new Request('https://chat.test/api/auth/ok'),
      )
      expect(response.status).toBe(200)
    } finally {
      await handle.close()
    }
  })

  test('limits sign-in calls per client IP, read from the Fly header', async () => {
    const handle = createDb('postgres://u:p@127.0.0.1:1/none')
    try {
      const auth = createAuth({
        config: loadConfig(loginEnv()),
        db: handle.db,
        logger,
      })
      const signIn = (ip: string, forwarded = ip) =>
        auth.handler(
          new Request('https://chat.test/api/auth/sign-in/social', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: 'https://chat.test',
              'fly-client-ip': ip,
              // a client can send this; it must not pick the limiter's key
              'x-forwarded-for': forwarded,
            },
            body: JSON.stringify({ provider: 'google' }),
          }),
        )
      const statuses: number[] = []
      for (let call = 0; call < 11; call += 1) {
        statuses.push(
          (await signIn('203.0.113.7', `198.51.100.${String(call)}`)).status,
        )
      }
      expect(statuses.slice(0, 10)).not.toContain(429)
      expect(statuses[10]).toBe(429)
      expect((await signIn('203.0.113.8')).status).not.toBe(429)
    } finally {
      await handle.close()
    }
  })

  test('names every missing login key', () => {
    const handle = createDb('postgres://u:p@127.0.0.1:1/none')
    try {
      const config = loadConfig({
        HTTP_CONTACT: 'dev@example.com',
        AUTH_SECRET: loginEnv().AUTH_SECRET ?? '',
      })
      expect(() => createAuth({ config, db: handle.db, logger })).toThrow(
        ConfigError,
      )
      expect(() => createAuth({ config, db: handle.db, logger })).toThrow(
        /GOOGLE_CLIENT_ID[\s\S]*FIRST_ADMIN_EMAIL/,
      )
    } finally {
      void handle.close()
    }
  })
})

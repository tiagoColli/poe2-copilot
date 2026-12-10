import { loadConfig, requireConfigKeys } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import {
  googleProfile,
  loginEnv,
  TEST_AUTH_SECRET,
  TEST_BASE_URL,
  TEST_FIRST_ADMIN,
} from './testing.ts'

describe('loginEnv', () => {
  test('has every login key, so a config built from it passes requireConfigKeys', () => {
    const config = loadConfig(loginEnv())
    const keys = requireConfigKeys(config, [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'AUTH_SECRET',
      'PUBLIC_BASE_URL',
      'FIRST_ADMIN_EMAIL',
    ] as const)
    expect(keys.PUBLIC_BASE_URL).toBe(TEST_BASE_URL)
    expect(keys.FIRST_ADMIN_EMAIL).toBe(TEST_FIRST_ADMIN)
    expect(keys.AUTH_SECRET).toBe(TEST_AUTH_SECRET)
  })

  test('an override replaces one key and keeps the rest', () => {
    const env = loginEnv({ PUBLIC_BASE_URL: 'https://other.test' })
    expect(env.PUBLIC_BASE_URL).toBe('https://other.test')
    expect(env.AUTH_SECRET).toBe(TEST_AUTH_SECRET)
  })
})

describe('googleProfile', () => {
  test('is a verified, unexpired Google profile for the email', () => {
    const profile = googleProfile({ email: 'a@example.com' })
    expect(profile.email).toBe('a@example.com')
    expect(profile.email_verified).toBe(true)
    expect(profile.iss).toBe('https://accounts.google.com')
    expect(profile.exp).toBeGreaterThan(Math.floor(Date.now() / 1000))
  })

  test('each email gets its own subject, and an override wins', () => {
    expect(googleProfile({ email: 'a@example.com' }).sub).not.toBe(
      googleProfile({ email: 'b@example.com' }).sub,
    )
    expect(
      googleProfile({ email: 'a@example.com', email_verified: false })
        .email_verified,
    ).toBe(false)
  })
})

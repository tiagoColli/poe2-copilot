import { describe, expect, test } from 'vitest'
import { isAuthorized } from './auth.ts'

const TOKEN = 'a'.repeat(32)

describe('isAuthorized', () => {
  test('accepts the exact bearer token', () => {
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true)
  })

  test('the scheme is case-insensitive', () => {
    expect(isAuthorized(`bearer ${TOKEN}`, TOKEN)).toBe(true)
  })

  test.each([
    ['no header', undefined],
    ['empty header', ''],
    ['another scheme', `Basic ${TOKEN}`],
    ['the token with no scheme', TOKEN],
    ['a wrong token', `Bearer ${'b'.repeat(32)}`],
    ['a token that is a prefix', `Bearer ${TOKEN.slice(0, 31)}`],
    ['a token with extra text', `Bearer ${TOKEN} extra`],
    ['a bearer with no token', 'Bearer '],
  ])('refuses %s', (_name, header) => {
    expect(isAuthorized(header, TOKEN)).toBe(false)
  })
})

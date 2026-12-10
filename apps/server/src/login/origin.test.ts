import { describe, expect, test } from 'vitest'
import { isSameOriginRequest } from './origin.ts'

const ORIGIN = 'https://chat.example'

function allowed(
  method: string,
  headers: { site?: string; origin?: string },
): boolean {
  return isSameOriginRequest(
    method,
    {
      ...(headers.site !== undefined && { 'sec-fetch-site': headers.site }),
      ...(headers.origin !== undefined && { origin: headers.origin }),
    },
    ORIGIN,
  )
}

describe('isSameOriginRequest', () => {
  test.each(['GET', 'HEAD', 'OPTIONS'])('%s is always allowed', method => {
    expect(
      allowed(method, { site: 'cross-site', origin: 'https://evil.example' }),
    ).toBe(true)
  })

  test.each([
    ['same-origin', 'https://chat.example'],
    ['same-origin', undefined],
    [undefined, 'https://chat.example'],
  ])('allows a POST with Sec-Fetch-Site %s and Origin %s', (site, origin) => {
    expect(
      allowed('POST', { ...(site && { site }), ...(origin && { origin }) }),
    ).toBe(true)
  })

  test.each([
    ['cross-site', 'https://evil.example'],
    ['same-site', 'https://api.chat.example'],
    [undefined, 'https://evil.example'],
    [undefined, 'null'],
    [undefined, undefined],
    ['none', undefined],
    ['same-origin', 'https://evil.example'],
  ])('refuses a POST with Sec-Fetch-Site %s and Origin %s', (site, origin) => {
    expect(
      allowed('POST', { ...(site && { site }), ...(origin && { origin }) }),
    ).toBe(false)
  })

  test.each(['PUT', 'PATCH', 'DELETE'])('refuses a cross-site %s', method => {
    expect(allowed(method, { site: 'cross-site' })).toBe(false)
  })

  test('refuses a matching Origin when the browser says cross-site', () => {
    expect(allowed('POST', { site: 'cross-site', origin: ORIGIN })).toBe(false)
  })
})

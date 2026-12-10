import { describe, expect, test } from 'vitest'
import { ALLOWED_LINKS, isAllowedLink } from './link-policy'

describe('isAllowedLink', () => {
  test.each([
    ['https://poe.ninja/economy'],
    ['HTTPS://POE.NINJA/'],
    ['https://www.youtube.com/watch?v=x'],
  ])('allows %s', url => {
    expect(isAllowedLink(url)).toBe(true)
  })

  test.each([
    ['https://poe.ninja.evil.com/'],
    ['https://poe.ninja@evil.com/'],
    ['https://evil.com/?u=https://poe.ninja/'],
    ['http://poe.ninja/'],
    ['//poe.ninja/'],
    ['//evil.com/'],
    ['javascript:alert(1)'],
    ['JaVaScRiPt:alert(1)'],
    ['data:text/html,x'],
    ['file:///etc/passwd'],
    ['vbscript:x'],
    ['https://poe.ninja:8443/'],
    ['https://sub.poe.ninja/'],
    ['#section'],
    ['/c/123'],
    [''],
    ['not a url'],
    [`https://poe.ninja/${'a'.repeat(5000)}`.replace('poe.ninja', 'evil.com')],
    ['mailto:x@evil.com'],
    ['tel:1'],
    ['sms:1'],
    ['ftp://evil.com/'],
    ['irc://evil.com/x'],
    ['ircs://evil.com/x'],
    ['xmpp:x@evil.com'],
    ['blob:https://poe.ninja/x'],
  ])('blocks %s', url => {
    expect(isAllowedLink(url)).toBe(false)
  })

  test('every listed site is an https origin with a trailing slash', () => {
    for (const prefix of ALLOWED_LINKS) {
      expect(prefix).toMatch(/^https:\/\/[^/]+\/$/)
    }
  })
})

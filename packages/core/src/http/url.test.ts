import { describe, expect, test } from 'vitest'
import { isSecureUrl, scrubUrl } from './url.ts'

describe('scrubUrl', () => {
  test('redacts every query value and keeps the keys', () => {
    expect(scrubUrl('https://h.test/p?token=abc&league=Standard')).toBe(
      'https://h.test/p?token=[REDACTED]&league=[REDACTED]',
    )
  })

  test('drops userinfo', () => {
    expect(scrubUrl('https://u:pw-s3@h.test/p')).toBe('https://h.test/p')
  })

  test('drops the fragment', () => {
    expect(scrubUrl('https://h.test/p#frag-s4')).toBe('https://h.test/p')
  })

  test('keeps a key without a value as it is', () => {
    expect(scrubUrl('https://h.test/p?flag')).toBe('https://h.test/p?flag')
  })

  test('never returns an unparsable URL', () => {
    expect(scrubUrl('not a url ?token=s5')).toBe('[invalid url]')
  })

  test('accepts a URL object', () => {
    expect(scrubUrl(new URL('https://h.test/a?b=c'))).toBe(
      'https://h.test/a?b=[REDACTED]',
    )
  })
})

describe('isSecureUrl', () => {
  test.each([
    'https://h.test/p',
    'http://localhost:3000/p',
    'http://127.0.0.1:3000/p',
    'http://[::1]:3000/p',
  ])('%s is accepted', url => {
    expect(isSecureUrl(url)).toBe(true)
  })

  test.each([
    'http://h.test/p',
    'http://127.0.0.1.h.test/p',
    'ftp://127.0.0.1/p',
    'file:///etc/hosts',
    'javascript:void 0',
    '//h.test/p',
    '/p',
    '',
  ])('%s is refused', url => {
    expect(isSecureUrl(url)).toBe(false)
  })
})

import { describe, expect, test } from 'vitest'
import { assertSha256Hex, isSha256Hex, sha256Hex } from './hash.ts'

const VALID = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'

describe('sha256Hex', () => {
  test('hashes abc to the known vector', () => {
    expect(sha256Hex(Buffer.from('abc'))).toBe(VALID)
  })

  test('hashes empty bytes to the known vector', () => {
    expect(sha256Hex(Buffer.alloc(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })
})

describe('assertSha256Hex', () => {
  test('accepts 64 lowercase hex characters', () => {
    expect(() => {
      assertSha256Hex(VALID)
    }).not.toThrow()
    expect(isSha256Hex(VALID)).toBe(true)
  })

  test.each([
    ['uppercase', VALID.toUpperCase()],
    ['63 characters', VALID.slice(1)],
    ['65 characters', `${VALID}0`],
    ['a path', '../../etc/passwd'],
    ['a non-hex letter', `g${VALID.slice(1)}`],
    ['not a string', 42],
  ])('rejects %s', (_name, value) => {
    expect(() => {
      assertSha256Hex(value)
    }).toThrow('not a SHA-256 hex hash')
    expect(isSha256Hex(value)).toBe(false)
  })
})

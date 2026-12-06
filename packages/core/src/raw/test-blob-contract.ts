import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import type { BlobBackend } from './blob-backend.ts'
import { sha256Hex } from './hash.ts'

export type BlobBackendRunner = (
  fn: (backend: BlobBackend) => Promise<void>,
) => Promise<void>

const MALFORMED = ['', 'A'.repeat(64), 'a'.repeat(63), '../../etc/passwd']

function blob(bytes: Uint8Array): { hash: string; bytes: Buffer } {
  const buffer = Buffer.from(bytes)
  return { hash: sha256Hex(buffer), bytes: buffer }
}

export function blobBackendContract(run: BlobBackendRunner): void {
  test('get and has on an empty store return nothing', () =>
    run(async backend => {
      const { hash } = blob(Buffer.from('absent'))
      expect(await backend.get(hash)).toBeUndefined()
      expect(await backend.has(hash)).toBe(false)
    }))

  test('put then get returns the same bytes', () =>
    run(async backend => {
      const { hash, bytes } = blob(Buffer.from('{"a":1}'))
      await backend.put(hash, bytes)
      expect(await backend.get(hash)).toEqual(bytes)
      expect(await backend.has(hash)).toBe(true)
    }))

  test('a second put of the same hash leaves the bytes unchanged', () =>
    run(async backend => {
      const { hash, bytes } = blob(Buffer.from('twice'))
      await backend.put(hash, bytes)
      await backend.put(hash, bytes)
      expect(await backend.get(hash)).toEqual(bytes)
    }))

  test('empty bytes round-trip', () =>
    run(async backend => {
      const { hash, bytes } = blob(Buffer.alloc(0))
      await backend.put(hash, bytes)
      const got = await backend.get(hash)
      expect(Buffer.isBuffer(got)).toBe(true)
      expect(got?.byteLength).toBe(0)
    }))

  test('binary bytes round-trip unchanged', () =>
    run(async backend => {
      const { hash, bytes } = blob(Buffer.from([0x00, 0xff, 0xfe, 0x80]))
      await backend.put(hash, bytes)
      const got = await backend.get(hash)
      expect(Buffer.isBuffer(got)).toBe(true)
      expect([...(got ?? [])]).toEqual([0x00, 0xff, 0xfe, 0x80])
    }))

  test('10 MB of random bytes round-trip', () =>
    run(async backend => {
      const { hash, bytes } = blob(randomBytes(10 * 1024 * 1024))
      await backend.put(hash, bytes)
      const got = await backend.get(hash)
      expect(got?.equals(bytes)).toBe(true)
    }))

  test.each(MALFORMED)(
    'a malformed hash %j is refused by put, get, has and location',
    malformed =>
      run(async backend => {
        const bytes = Buffer.from('malformed')
        await expect(backend.put(malformed, bytes)).rejects.toThrow(
          'not a SHA-256 hex hash',
        )
        await expect(backend.get(malformed)).rejects.toThrow(
          'not a SHA-256 hex hash',
        )
        await expect(backend.has(malformed)).rejects.toThrow(
          'not a SHA-256 hex hash',
        )
        expect(() => backend.location(malformed)).toThrow(
          'not a SHA-256 hex hash',
        )
        expect(await backend.has(sha256Hex(bytes))).toBe(false)
      }),
  )

  test('put refuses bytes that do not hash to the given hash and stores nothing', () =>
    run(async backend => {
      const { hash } = blob(Buffer.from('named'))
      await expect(backend.put(hash, Buffer.from('other'))).rejects.toThrow(
        'do not hash to',
      )
      expect(await backend.has(hash)).toBe(false)
      expect(await backend.get(hash)).toBeUndefined()
    }))

  test('location starts with the kind, holds the hash and uses forward slashes', () =>
    run(backend => {
      const { hash } = blob(Buffer.from('where'))
      const location = backend.location(hash)
      expect(location.startsWith(`${backend.kind}:`)).toBe(true)
      expect(location).toContain(hash)
      expect(location).not.toContain('\\')
      return Promise.resolve()
    }))
}

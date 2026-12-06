import { describe, expect, test } from 'vitest'
import { readVerified } from './blob-backend.ts'
import { RawObjectCorruptError, RawObjectMissingError } from './errors.ts'
import { sha256Hex } from './hash.ts'
import { blobBackendContract } from './test-blob-contract.ts'
import { createMemoryBlobBackend } from './test-blob-backend.ts'

describe('memory blob backend', () => {
  blobBackendContract(async fn => {
    await fn(createMemoryBlobBackend())
  })

  test('copies bytes on the way in and out', async () => {
    const backend = createMemoryBlobBackend()
    const bytes = Buffer.from('abc')
    const hash = sha256Hex(bytes)
    await backend.put(hash, bytes)
    bytes.write('x')
    const got = await backend.get(hash)
    got?.write('y')
    expect((await backend.get(hash))?.toString()).toBe('abc')
  })
})

describe('readVerified', () => {
  const bytes = Buffer.from('stored')
  const hash = sha256Hex(bytes)

  test('returns the stored bytes', async () => {
    const backend = createMemoryBlobBackend()
    await backend.put(hash, bytes)
    expect(await readVerified(backend, hash)).toEqual(bytes)
  })

  test('throws RawObjectMissingError naming hash and location for an absent hash', async () => {
    const backend = createMemoryBlobBackend()
    const error = await readVerified(backend, hash).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RawObjectMissingError)
    expect(error).toMatchObject({ hash, location: backend.location(hash) })
  })

  test('throws RawObjectCorruptError when the backend returns other bytes', async () => {
    const backend = createMemoryBlobBackend()
    backend.replace(hash, Buffer.from('changed'))
    const error = await readVerified(backend, hash).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RawObjectCorruptError)
    expect(error).toMatchObject({ hash, location: backend.location(hash) })
  })

  test('refuses a malformed hash before reading', async () => {
    await expect(
      readVerified(createMemoryBlobBackend(), '../x'),
    ).rejects.toThrow('not a SHA-256 hex hash')
  })
})

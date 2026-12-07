import type { BlobBackend } from './blob-backend.ts'
import { assertBytesHashTo, assertSha256Hex, sha256Hex } from './hash.ts'

function checked<T>(hash: string, fn: () => T): Promise<T> {
  return new Promise(resolve => {
    assertSha256Hex(hash)
    resolve(fn())
  })
}

export function createMemoryBlobBackend(): BlobBackend & {
  size(): number
  replace(hash: string, bytes: Uint8Array): void
} {
  const blobs = new Map<string, Buffer>()
  return {
    kind: 'memory',
    put: (hash, bytes) =>
      checked(hash, () => {
        assertBytesHashTo(hash, bytes)
        const existing = blobs.get(hash)
        if (existing === undefined || sha256Hex(existing) !== hash) {
          blobs.set(hash, Buffer.from(bytes))
        }
      }),
    get: hash =>
      checked(hash, () => {
        const bytes = blobs.get(hash)
        return bytes === undefined ? undefined : Buffer.from(bytes)
      }),
    has: hash => checked(hash, () => blobs.has(hash)),
    location(hash) {
      assertSha256Hex(hash)
      return `memory:sha256/${hash}`
    },
    size: () => blobs.size,
    replace(hash, bytes) {
      blobs.set(hash, Buffer.from(bytes))
    },
  }
}

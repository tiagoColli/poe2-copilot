import { RawObjectCorruptError, RawObjectMissingError } from './errors.ts'
import { assertSha256Hex, sha256Hex } from './hash.ts'

export type BlobBackend = {
  readonly kind: string
  put(hash: string, bytes: Uint8Array): Promise<void>
  get(hash: string): Promise<Buffer | undefined>
  has(hash: string): Promise<boolean>
  /** `<kind>:<key>` with `/` separators and no root path. */
  location(hash: string): string
}

export async function readVerified(
  backend: BlobBackend,
  hash: string,
): Promise<Buffer> {
  assertSha256Hex(hash)
  const bytes = await backend.get(hash)
  if (bytes === undefined) {
    throw new RawObjectMissingError(hash, backend.location(hash))
  }
  if (sha256Hex(bytes) !== hash) {
    throw new RawObjectCorruptError(hash, backend.location(hash))
  }
  return bytes
}

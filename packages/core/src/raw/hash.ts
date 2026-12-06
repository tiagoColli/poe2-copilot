import { createHash } from 'node:crypto'

const SHA256_HEX = /^[0-9a-f]{64}$/

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value)
}

export function assertSha256Hex(value: unknown): asserts value is string {
  if (!isSha256Hex(value)) {
    throw new Error(
      `not a SHA-256 hex hash (64 lowercase hex characters): ${JSON.stringify(String(value).slice(0, 80))}`,
    )
  }
}

export function assertBytesHashTo(hash: string, bytes: Uint8Array): void {
  if (sha256Hex(bytes) !== hash) {
    throw new Error(`raw store: bytes do not hash to ${hash}`)
  }
}

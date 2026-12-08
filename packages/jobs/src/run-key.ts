import { createHash } from 'node:crypto'

/** A run key for a job whose request is several values: always 64 characters, whatever the values hold. */
export function digestKey(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BlobBackend } from './blob-backend.ts'
import { RawObjectIoError } from './errors.ts'
import { assertBytesHashTo, assertSha256Hex, sha256Hex } from './hash.ts'

export type FileBlobBackendOptions = {
  rename?: (from: string, to: string) => Promise<void>
}

const ALREADY_THERE: ReadonlySet<unknown> = new Set([
  'EEXIST',
  'EPERM',
  'EBUSY',
])

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function key(hash: string): string {
  assertSha256Hex(hash)
  return `sha256/${hash.slice(0, 2)}/${hash}`
}

function ioError(hash: string, operation: string, error: unknown): unknown {
  if (error instanceof RawObjectIoError) return error
  const code = errorCode(error)
  if (typeof code !== 'string') return error
  return new RawObjectIoError(hash, `file:${key(hash)}`, operation, code)
}

async function readOrUndefined(
  path: string,
  hash: string,
): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw ioError(hash, 'read', error)
  }
}

async function holds(path: string, hash: string): Promise<boolean> {
  const bytes = await readOrUndefined(path, hash)
  return bytes !== undefined && sha256Hex(bytes) === hash
}

export function createFileBlobBackend(
  root: string,
  options: FileBlobBackendOptions = {},
): BlobBackend {
  const renameFile = options.rename ?? rename
  const pathOf = (hash: string) => join(root, ...key(hash).split('/'))

  async function write(target: string, hash: string, bytes: Uint8Array) {
    if (await holds(target, hash)) return
    await mkdir(join(target, '..'), { recursive: true })
    const temp = `${target}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await writeFile(temp, bytes, { flag: 'wx' })
      try {
        await renameFile(temp, target)
      } catch (error) {
        if (ALREADY_THERE.has(errorCode(error)) && (await holds(target, hash)))
          return
        throw error
      }
    } finally {
      await rm(temp, { force: true })
    }
  }

  return {
    kind: 'file',

    async put(hash, bytes) {
      const target = pathOf(hash)
      assertBytesHashTo(hash, bytes)
      try {
        await write(target, hash, bytes)
      } catch (error) {
        throw ioError(hash, 'write', error)
      }
    },

    get: async hash => readOrUndefined(pathOf(hash), hash),

    async has(hash) {
      try {
        return (await stat(pathOf(hash))).isFile()
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return false
        throw ioError(hash, 'stat', error)
      }
    },

    location: hash => `file:${key(hash)}`,
  }
}

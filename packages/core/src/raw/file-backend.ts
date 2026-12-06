import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BlobBackend } from './blob-backend.ts'
import { assertSha256Hex, sha256Hex } from './hash.ts'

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

async function readOrUndefined(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

async function holds(path: string, hash: string): Promise<boolean> {
  const bytes = await readOrUndefined(path)
  return bytes !== undefined && sha256Hex(bytes) === hash
}

export function createFileBlobBackend(
  root: string,
  options: FileBlobBackendOptions = {},
): BlobBackend {
  const renameFile = options.rename ?? rename
  const pathOf = (hash: string) => join(root, ...key(hash).split('/'))

  return {
    kind: 'file',

    async put(hash, bytes) {
      const target = pathOf(hash)
      if (await holds(target, hash)) return
      await mkdir(join(target, '..'), { recursive: true })
      const temp = `${target}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`
      try {
        await writeFile(temp, bytes, { flag: 'wx' })
        try {
          await renameFile(temp, target)
        } catch (error) {
          if (
            ALREADY_THERE.has(errorCode(error)) &&
            (await holds(target, hash))
          )
            return
          throw error
        }
      } finally {
        await rm(temp, { force: true })
      }
    },

    get: async hash => readOrUndefined(pathOf(hash)),

    async has(hash) {
      try {
        return (await stat(pathOf(hash))).isFile()
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return false
        throw error
      }
    },

    location: hash => `file:${key(hash)}`,
  }
}

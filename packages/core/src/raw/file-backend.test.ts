import {
  mkdtemp,
  mkdir,
  readdir,
  rm,
  stat,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { readVerified } from './blob-backend.ts'
import { RawObjectIoError } from './errors.ts'
import { createFileBlobBackend } from './file-backend.ts'
import { sha256Hex } from './hash.ts'
import { blobBackendContract } from '@poe2/core/raw-blob-contract'

function codeError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code })
}

const BYTES = Buffer.from('{"leagues":["Dawn"]}')
const HASH = sha256Hex(BYTES)

describe('file blob backend', () => {
  blobBackendContract(async fn => {
    const root = await mkdtemp(join(tmpdir(), 'poe2-raw-'))
    try {
      await fn(createFileBlobBackend(root))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('file blob backend on disk', () => {
  let root: string
  const pathOf = (hash: string) => join(root, 'sha256', hash.slice(0, 2), hash)
  const folderOf = (hash: string) => join(root, 'sha256', hash.slice(0, 2))

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'poe2-raw-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('a new put writes sha256/<aa>/<hash> and leaves no temp file', async () => {
    await createFileBlobBackend(root).put(HASH, BYTES)
    expect(await readdir(folderOf(HASH))).toEqual([HASH])
  })

  test('a put over a valid file does not rewrite it', async () => {
    const backend = createFileBlobBackend(root)
    await backend.put(HASH, BYTES)
    const past = new Date('2020-01-01T00:00:00Z')
    await utimes(pathOf(HASH), past, past)
    const before = await stat(pathOf(HASH))
    await backend.put(HASH, BYTES)
    const after = await stat(pathOf(HASH))
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.ino).toBe(before.ino)
  })

  test('a put over a truncated file rewrites it', async () => {
    const backend = createFileBlobBackend(root)
    await backend.put(HASH, BYTES)
    await truncate(pathOf(HASH), 3)
    await backend.put(HASH, BYTES)
    expect(await readVerified(backend, HASH)).toEqual(BYTES)
  })

  test.each(['EPERM', 'EBUSY', 'EEXIST'])(
    'a rename failing with %s while a valid target exists counts as stored',
    async code => {
      const backend = createFileBlobBackend(root, {
        rename: async () => {
          await writeFile(pathOf(HASH), BYTES)
          throw codeError(code)
        },
      })
      await backend.put(HASH, BYTES)
      expect(await readdir(folderOf(HASH))).toEqual([HASH])
    },
  )

  test('a rename failing with EPERM and no target rejects and removes the temp file', async () => {
    const backend = createFileBlobBackend(root, {
      rename: () => Promise.reject(codeError('EPERM')),
    })
    await expect(backend.put(HASH, BYTES)).rejects.toMatchObject({
      code: 'POE2_RAW_IO',
      fsCode: 'EPERM',
    })
    expect(await readdir(folderOf(HASH))).toEqual([])
  })

  test.each(['ENOSPC', 'EACCES'])(
    'a rename failing with %s rejects even when a valid target exists',
    async code => {
      const backend = createFileBlobBackend(root, {
        rename: async () => {
          await writeFile(pathOf(HASH), BYTES)
          throw codeError(code)
        },
      })
      await expect(backend.put(HASH, BYTES)).rejects.toMatchObject({
        code: 'POE2_RAW_IO',
        fsCode: code,
      })
      expect(await readdir(folderOf(HASH))).toEqual([HASH])
    },
  )

  test('a rename failing with EPERM over a damaged target rejects', async () => {
    const backend = createFileBlobBackend(root, {
      rename: async () => {
        await writeFile(pathOf(HASH), 'damaged')
        throw codeError('EPERM')
      },
    })
    await expect(backend.put(HASH, BYTES)).rejects.toMatchObject({
      code: 'POE2_RAW_IO',
      fsCode: 'EPERM',
    })
    expect(await readdir(folderOf(HASH))).toEqual([HASH])
  })

  test('five concurrent puts of one hash leave one file and no temp files', async () => {
    const backend = createFileBlobBackend(root)
    await Promise.all(Array.from({ length: 5 }, () => backend.put(HASH, BYTES)))
    expect(await readdir(folderOf(HASH))).toEqual([HASH])
    expect(await readVerified(backend, HASH)).toEqual(BYTES)
  })

  test('get for a hash whose folder does not exist returns undefined', async () => {
    expect(await createFileBlobBackend(root).get(HASH)).toBeUndefined()
  })

  test('put creates a root folder that does not exist yet', async () => {
    const nested = join(root, 'not', 'yet')
    const backend = createFileBlobBackend(nested)
    await backend.put(HASH, BYTES)
    expect(await backend.get(HASH)).toEqual(BYTES)
  })

  test('location is file:sha256/<aa>/<hash> with forward slashes', () => {
    expect(createFileBlobBackend(root).location(HASH)).toBe(
      `file:sha256/${HASH.slice(0, 2)}/${HASH}`,
    )
  })

  test('a read error other than ENOENT is rethrown', async () => {
    await mkdir(pathOf(HASH), { recursive: true })
    await expect(createFileBlobBackend(root).get(HASH)).rejects.toMatchObject({
      code: 'POE2_RAW_IO',
      fsCode: 'EISDIR',
    })
  })

  test('an fs error names the location, never the root folder', async () => {
    await mkdir(pathOf(HASH), { recursive: true })
    const error: unknown = await createFileBlobBackend(root)
      .put(HASH, BYTES)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RawObjectIoError)
    const { message } = error as RawObjectIoError
    expect(message).toContain(`file:sha256/${HASH.slice(0, 2)}/${HASH}`)
    expect(message).not.toContain(root)
    expect(JSON.stringify(error)).not.toContain(root)
  })

  test('malformed hashes write no file anywhere near the root', async () => {
    const store = join(root, 'a', 'b', 'c', 'store')
    const backend = createFileBlobBackend(store)
    for (const malformed of ['../../etc/passwd', '..', 'A'.repeat(64)]) {
      await expect(backend.put(malformed, BYTES)).rejects.toThrow()
      await expect(backend.get(malformed)).rejects.toThrow()
      await expect(backend.has(malformed)).rejects.toThrow()
    }
    const entries = await readdir(root, {
      recursive: true,
      withFileTypes: true,
    })
    expect(entries.filter(entry => !entry.isDirectory())).toEqual([])
  })
})

import {
  createFileBlobBackend,
  createRawRegistry,
  RawDatasetRefusedError,
  RawObjectCorruptError,
  RawObjectMissingError,
  sha256Hex,
  type BlobBackend,
} from '@poe2/core'
import { createMemoryBlobBackend } from '@poe2/core/raw-blob-testing'
import { eq, sql } from 'drizzle-orm'
import { mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import { createRawStore, rawStoreUsage } from './raw-store.ts'
import { rawObjects } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const registry = createRawRegistry([
  { source: 'test-src', kind: 'files' },
  { source: 'test-src', kind: 'other' },
  { source: 'test-src2', kind: 'files' },
  { source: 'test-concurrent', kind: 'files' },
])

const T0 = Date.UTC(2026, 0, 1)
const JSON_TYPE = { contentType: 'application/json' }
const A = Buffer.from('{"a":1}')
const B = Buffer.from('{"b":2}')
const C = Buffer.from('{"c":3}')

function steppingClock() {
  let t = T0
  return {
    now: () => {
      const now = t
      t += 1000
      return now
    },
  }
}

let root: string
let backend: BlobBackend

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'poe2-raw-store-'))
  backend = createFileBlobBackend(root)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const pathOf = (hash: string) => join(root, 'sha256', hash.slice(0, 2), hash)
const filesIn = (hash: string) =>
  readdir(join(root, 'sha256', hash.slice(0, 2)))

function storeFor(tx: Db) {
  return createRawStore({ db: tx, backend, registry, clock: steppingClock() })
}

function rowsOf(tx: Db, source: string) {
  return tx
    .select()
    .from(rawObjects)
    .where(eq(rawObjects.source, source))
    .orderBy(rawObjects.id)
}

describe('RawStore put and get', () => {
  test('a repeated put with a null label updates the row instead of adding one', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await rowsOf(tx, 'test-src')).toHaveLength(1)
    }))

  test('put stores the bytes and a raw_objects row with every metadata field', () =>
    withRollback(db, async tx => {
      const hash = await storeFor(tx).put(
        'test-src',
        'files:Dawn',
        'v1',
        A,
        JSON_TYPE,
      )
      expect(hash).toBe(sha256Hex(A))
      const [row, ...rest] = await rowsOf(tx, 'test-src')
      expect(rest).toEqual([])
      expect(row).toMatchObject({
        hash,
        source: 'test-src',
        dataset: 'files:Dawn',
        label: 'v1',
        size: A.byteLength,
        contentType: 'application/json',
        storedAt: new Date(T0),
        lastPutAt: new Date(T0),
        location: `file:sha256/${hash.slice(0, 2)}/${hash}`,
      })
      expect(await filesIn(hash)).toEqual([hash])
    }))

  test('get returns the bytes put under the hash', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.get(hash)).toEqual(A)
    }))

  test('putting the same bytes twice keeps one file and one row and returns the same hash', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const first = await store.put('test-src', 'files', 'v1', A, JSON_TYPE)
      const second = await store.put('test-src', 'files', 'v1', A, JSON_TYPE)
      expect(second).toBe(first)
      expect(await filesIn(first)).toEqual([first])
      const rows = await rowsOf(tx, 'test-src')
      expect(rows).toHaveLength(1)
      expect(rows[0]?.storedAt).toEqual(new Date(T0))
      expect(rows[0]?.lastPutAt).toEqual(new Date(T0 + 1000))
    }))

  test('the same bytes under another label keep one file and add a row', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', 'v1', A, JSON_TYPE)
      await store.put('test-src', 'files', 'v2', A, JSON_TYPE)
      expect(await filesIn(hash)).toEqual([hash])
      expect(await rowsOf(tx, 'test-src')).toHaveLength(2)
    }))

  test('put refuses an unregistered pair before writing a file or a row', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await expect(
        store.put('vendor', 'transcript:abc', null, A, JSON_TYPE),
      ).rejects.toBeInstanceOf(RawDatasetRefusedError)
      await expect(
        store.put('test-src', 'transcript:abc', null, A, JSON_TYPE),
      ).rejects.toBeInstanceOf(RawDatasetRefusedError)
      expect(await backend.has(sha256Hex(A))).toBe(false)
      expect(await rowsOf(tx, 'vendor')).toEqual([])
      expect(await rowsOf(tx, 'test-src')).toEqual([])
    }))

  test.each([
    ['an empty label', '', JSON_TYPE, 'label'],
    ['a label with a NUL byte', 'v\u00001', JSON_TYPE, 'label'],
    ['a label over 512 characters', 'x'.repeat(513), JSON_TYPE, 'label'],
    ['an empty content type', null, { contentType: '' }, 'contentType'],
    [
      'a content type with a control character',
      null,
      { contentType: 'application/json\n' },
      'contentType',
    ],
    [
      'a content type over 255 characters',
      null,
      { contentType: `text/${'x'.repeat(251)}` },
      'contentType',
    ],
  ])(
    '%s is refused before anything is written',
    (_name, label, options, message) =>
      withRollback(db, async tx => {
        await expect(
          storeFor(tx).put('test-src', 'files', label, A, options),
        ).rejects.toThrow(message)
        expect(await backend.has(sha256Hex(A))).toBe(false)
        expect(await rowsOf(tx, 'test-src')).toEqual([])
      }),
  )

  test('the same bytes from two sources keep one file and two rows', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src2', 'files', null, A, JSON_TYPE)
      expect(await filesIn(hash)).toEqual([hash])
      expect(await rowsOf(tx, 'test-src')).toHaveLength(1)
      expect(await rowsOf(tx, 'test-src2')).toHaveLength(1)
    }))

  test('get throws RawObjectMissingError naming the hash when the file is gone', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', null, A, JSON_TYPE)
      await unlink(pathOf(hash))
      const error = await store.get(hash).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(RawObjectMissingError)
      expect(error).toMatchObject({ hash, location: backend.location(hash) })
      expect((error as Error).message).toContain(hash)
      expect((error as Error).message).not.toContain(root)

      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.get(hash)).toEqual(A)
    }))

  test('get throws RawObjectCorruptError when the file was changed', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', null, A, JSON_TYPE)
      await writeFile(pathOf(hash), B)
      const error = await store.get(hash).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(RawObjectCorruptError)
      expect(error).toMatchObject({ hash })
    }))

  test('a file stored without a row gets its row on the next put', () =>
    withRollback(db, async tx => {
      const hash = sha256Hex(A)
      await backend.put(hash, A)
      await storeFor(tx).put('test-src', 'files', null, A, JSON_TYPE)
      expect(await rowsOf(tx, 'test-src')).toMatchObject([{ hash }])
    }))

  test('get with a valid hash reads the backend only, never the database', async () => {
    const memory = createMemoryBlobBackend()
    const hash = sha256Hex(A)
    await memory.put(hash, A)
    const noDb = new Proxy(db, {
      get() {
        throw new Error('the database was used')
      },
    })
    const store = createRawStore({ db: noDb, backend: memory, registry })
    expect(await store.get(hash)).toEqual(A)
  })

  test('get with a malformed hash touches neither the database nor the files', async () => {
    let reads = 0
    const memory = createMemoryBlobBackend()
    const counting: BlobBackend = {
      ...memory,
      get: hash => {
        reads += 1
        return memory.get(hash)
      },
    }
    const noDb = new Proxy(db, {
      get() {
        throw new Error('the database was used')
      },
    })
    const store = createRawStore({ db: noDb, backend: counting, registry })
    await expect(store.get('../../etc/passwd')).rejects.toThrow(
      'not a SHA-256 hex hash',
    )
    expect(reads).toBe(0)
  })

  test('9.5 MB of bytes are stored with their size', () =>
    withRollback(db, async tx => {
      const bytes = Buffer.alloc(9_500_000, 7)
      const store = storeFor(tx)
      const hash = await store.put('test-src', 'files', null, bytes, {
        contentType: 'application/octet-stream',
      })
      expect(await rowsOf(tx, 'test-src')).toMatchObject([{ size: 9_500_000 }])
      expect((await store.get(hash)).equals(bytes)).toBe(true)
    }))

  test('a later put with another content type updates the row', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'files', null, A, {
        contentType: 'text/plain',
      })
      expect(await rowsOf(tx, 'test-src')).toMatchObject([
        { contentType: 'text/plain' },
      ])
    }))

  test('the same bytes under another dataset of the source add a row', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'other', null, A, JSON_TYPE)
      expect(
        (await rowsOf(tx, 'test-src')).map(row => row.dataset).sort(),
      ).toEqual(['files', 'other'])
    }))
})

describe('RawStore outside a transaction', () => {
  afterEach(async () => {
    await db.delete(rawObjects).where(eq(rawObjects.source, 'test-concurrent'))
  })

  test('two concurrent puts of the same bytes leave one file and one row', async () => {
    const store = createRawStore({ db, backend, registry })
    const hashes = await Promise.all([
      store.put('test-concurrent', 'files', null, C, JSON_TYPE),
      store.put('test-concurrent', 'files', null, C, JSON_TYPE),
    ])
    expect(hashes).toEqual([sha256Hex(C), sha256Hex(C)])
    expect(await filesIn(sha256Hex(C))).toEqual([sha256Hex(C)])
    expect(await rowsOf(db, 'test-concurrent')).toHaveLength(1)
  })
})

describe('sameAsLast', () => {
  const hashA = sha256Hex(A)
  const hashB = sha256Hex(B)

  test('sameAsLast is false when nothing was stored for the source and dataset', () =>
    withRollback(db, async tx => {
      expect(await storeFor(tx).sameAsLast('test-src', 'files', hashA)).toBe(
        false,
      )
    }))

  test('after one put it is true for that hash only', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.sameAsLast('test-src', 'files', hashA)).toBe(true)
      expect(await store.sameAsLast('test-src', 'files', hashB)).toBe(false)
    }))

  test('A then B then A: sameAsLast is true for A and false for B', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'files', null, B, JSON_TYPE)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.sameAsLast('test-src', 'files', hashA)).toBe(true)
      expect(await store.sameAsLast('test-src', 'files', hashB)).toBe(false)
    }))

  test('the last put wins across labels', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', 'v1', A, JSON_TYPE)
      await store.put('test-src', 'files', 'v2', B, JSON_TYPE)
      expect(await store.sameAsLast('test-src', 'files', hashB)).toBe(true)
      expect(await store.sameAsLast('test-src', 'files', hashA)).toBe(false)
    }))

  test('datasets of one source are separate', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'other', null, B, JSON_TYPE)
      expect(await store.sameAsLast('test-src', 'files', hashA)).toBe(true)
      expect(await store.sameAsLast('test-src', 'other', hashB)).toBe(true)
    }))

  test('sources are separate', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.sameAsLast('test-src2', 'files', hashA)).toBe(false)
    }))

  test.each([0, 1, 2])(
    'three rows tied on last_put_at: the highest id is the last, inserted at position %i',
    position =>
      withRollback(db, async tx => {
        const rows = tiedRows(position)
        for (const values of rows) {
          await tx.insert(rawObjects).values(values)
        }
        const store = storeFor(tx)
        for (const [index, { hash }] of rows.entries()) {
          expect(await store.sameAsLast('test-src', 'files', hash)).toBe(
            index === position,
          )
        }
      }),
  )

  test('a malformed hash is refused', () =>
    withRollback(db, async tx => {
      await expect(
        storeFor(tx).sameAsLast('test-src', 'files', 'ABC'),
      ).rejects.toThrow('not a SHA-256 hex hash')
    }))
})

function tiedRows(position: number) {
  const tied = new Date(T0)
  const ids = [
    '00000000-0000-7000-8000-000000000001',
    '00000000-0000-7000-8000-000000000002',
  ]
  ids.splice(position, 0, '00000000-0000-7000-8000-000000000003')
  return [A, B, C].map((bytes, index) => {
    const hash = sha256Hex(bytes)
    return {
      id: ids[index] ?? '',
      hash,
      source: 'test-src',
      dataset: 'files',
      label: null,
      size: bytes.byteLength,
      contentType: 'application/json',
      storedAt: tied,
      lastPutAt: tied,
      location: backend.location(hash),
    }
  })
}

describe('latest', () => {
  const hashA = sha256Hex(A)
  const hashB = sha256Hex(B)

  test('latest is undefined when nothing was stored for the source and dataset', () =>
    withRollback(db, async tx => {
      expect(await storeFor(tx).latest('test-src', 'files')).toBeUndefined()
    }))

  test('latest returns the hash and stored time of the one row', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.latest('test-src', 'files')).toEqual({
        hash: hashA,
        storedAt: new Date(T0),
      })
    }))

  test.each([0, 1, 2])(
    'three rows tied on last_put_at: latest is the highest id, inserted at position %i',
    position =>
      withRollback(db, async tx => {
        const rows = tiedRows(position)
        for (const values of rows) {
          await tx.insert(rawObjects).values(values)
        }
        const store = storeFor(tx)
        const latest = await store.latest('test-src', 'files')
        expect(latest?.hash).toBe(rows[position]?.hash)
        expect(
          await store.sameAsLast('test-src', 'files', latest?.hash ?? ''),
        ).toBe(true)
      }),
  )

  test('A then B then A: latest is A with the stored time of its first put', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'files', null, B, JSON_TYPE)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      expect(await store.latest('test-src', 'files')).toEqual({
        hash: hashA,
        storedAt: new Date(T0),
      })
    }))

  test('latest does not return a row of another source', () =>
    withRollback(db, async tx => {
      const store = storeFor(tx)
      await store.put('test-src2', 'files', null, A, JSON_TYPE)
      expect(await store.latest('test-src', 'files')).toBeUndefined()
      expect((await store.latest('test-src2', 'files'))?.hash).toBe(hashA)
    }))

  test('latest matches the dataset exactly, not by prefix', () =>
    withRollback(db, async tx => {
      const prefixed = createRawStore({
        db: tx,
        backend,
        registry: createRawRegistry([{ source: 'test-src', kind: 'items' }]),
        clock: steppingClock(),
      })
      await prefixed.put('test-src', 'items:X Y', null, B, JSON_TYPE)
      expect(await prefixed.latest('test-src', 'items:X')).toBeUndefined()
      await prefixed.put('test-src', 'items:X', null, A, JSON_TYPE)
      expect((await prefixed.latest('test-src', 'items:X'))?.hash).toBe(hashA)
      expect((await prefixed.latest('test-src', 'items:X Y'))?.hash).toBe(hashB)
    }))
})

describe('rawStoreUsage', () => {
  test('an empty table uses nothing', () =>
    withRollback(db, async tx => {
      await tx.delete(rawObjects)
      expect(await rawStoreUsage(tx)).toEqual({
        files: 0,
        bytes: 0,
        alarmBytes: 5 * 1024 ** 3,
        over: false,
      })
    }))

  test('a hash shared by two sources counts once', () =>
    withRollback(db, async tx => {
      await tx.delete(rawObjects)
      const store = storeFor(tx)
      await store.put('test-src', 'files', null, A, JSON_TYPE)
      await store.put('test-src2', 'files', null, A, JSON_TYPE)
      await store.put('test-src', 'other', null, Buffer.from('xyz'), JSON_TYPE)
      expect(await rawStoreUsage(tx)).toMatchObject({
        files: 2,
        bytes: A.byteLength + 3,
      })
    }))

  test('bytes equal to the alarm threshold are over', () =>
    withRollback(db, async tx => {
      await tx.delete(rawObjects)
      await storeFor(tx).put('test-src', 'files', null, A, JSON_TYPE)
      expect(await rawStoreUsage(tx, A.byteLength)).toMatchObject({
        over: true,
      })
    }))

  test('bytes one below the alarm threshold are not over', () =>
    withRollback(db, async tx => {
      await tx.delete(rawObjects)
      await storeFor(tx).put('test-src', 'files', null, A, JSON_TYPE)
      expect(await rawStoreUsage(tx, A.byteLength + 1)).toMatchObject({
        over: false,
      })
    }))
})

describe('raw_objects as applied', () => {
  test('the unique key treats null labels as equal', async () => {
    const result = await db.execute<{ def: string }>(
      sql`select pg_get_constraintdef(oid) as def from pg_constraint
          where conrelid = 'raw_objects'::regclass and contype = 'u'`,
    )
    expect(result.rows).toEqual([
      { def: 'UNIQUE NULLS NOT DISTINCT (hash, source, dataset, label)' },
    ])
  })

  test('sameAsLast is served by an index on source, dataset and last_put_at', async () => {
    const result = await db.execute<{ def: string }>(
      sql`select indexdef as def from pg_indexes
          where tablename = 'raw_objects' and indexname like '%last_put_at%'`,
    )
    expect(result.rows.map(row => row.def)).toEqual([
      expect.stringMatching(/\(source, dataset, last_put_at\)$/),
    ])
  })
})

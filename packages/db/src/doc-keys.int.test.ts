import { afterAll, describe, expect, test, vi } from 'vitest'
import { findDocsByKeys } from './doc-keys.ts'
import { upsertDoc, type DocInput } from './docs.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

function doc(source: string, sourceKey: string, meta = {}): DocInput {
  return {
    kind: 'patch_note',
    source,
    sourceKey,
    title: sourceKey,
    fetchedAt: new Date('2026-12-07T00:00:00Z'),
    body: 'text',
    meta,
  }
}

describe('findDocsByKeys', () => {
  test('returns the rows of the given keys only', async () => {
    const found = await withRollback(db, async tx => {
      await upsertDoc(tx, doc('poe-forum', 'thread:1', { postId: 10 }))
      await upsertDoc(tx, doc('poe-forum', 'thread:2', { postId: 20 }))
      await upsertDoc(tx, doc('poe-forum', 'thread:3'))
      await upsertDoc(tx, doc('other', 'thread:1'))
      return findDocsByKeys(tx, 'poe-forum', [
        'thread:1',
        'thread:2',
        'thread:2',
        'thread:9',
      ])
    })
    expect(
      found.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey)),
    ).toEqual([
      { sourceKey: 'thread:1', meta: { postId: 10 } },
      { sourceKey: 'thread:2', meta: { postId: 20 } },
    ])
  })

  test('an empty key list returns nothing without a query error', async () => {
    await expect(findDocsByKeys(db, 'poe-forum', [])).resolves.toEqual([])
  })
})

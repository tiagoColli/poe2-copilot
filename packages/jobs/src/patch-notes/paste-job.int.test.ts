import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileBlobBackend,
  loadDatabaseConfig,
  loadEnvFile,
  RawObjectMissingError,
  sha256Hex,
} from '@poe2/core'
import { createRawStore, docs, gameVersions, type Db } from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { rawRegistry } from '@poe2/sources'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { testJobContext } from '../test-context.ts'
import { storePastedNote, type PasteData } from './paste-job.ts'
import { matchPatchNoteTitle } from './rules.ts'
import { PasteRefusedError, storePatchNote } from './store.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle
let rawRoot: string

beforeAll(() => {
  rawRoot = mkdtempSync(join(tmpdir(), 'poe2-paste-job-'))
})

afterAll(async () => {
  rmSync(rawRoot, { recursive: true, force: true })
  await handle.close()
})

const HTML = '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Pasted change.</li></ul>'

function context(tx: Db) {
  const rawStore = createRawStore({
    db: tx,
    backend: createFileBlobBackend(rawRoot),
    registry: rawRegistry,
  })
  return { ctx: testJobContext({ db: tx, rawStore }), rawStore }
}

async function put(tx: Db, text: string, format: 'html' | 'markdown' = 'html') {
  const { rawStore } = context(tx)
  return rawStore.put('manual', 'patch-note', '0.5.5h', Buffer.from(text), {
    contentType: format === 'html' ? 'text/html' : 'text/markdown',
  })
}

function data(rawHash: string, overrides: Partial<PasteData> = {}): PasteData {
  return {
    rawHash,
    format: 'html',
    threadId: 4016602,
    host: 'www.pathofexile.com',
    title: '0.5.5h Patch Notes',
    date: '2026-11-17T23:23:33Z',
    dateOnly: false,
    replace: false,
    ...overrides,
  }
}

async function stored(tx: Db) {
  const [row] = await tx
    .select()
    .from(docs)
    .where(eq(docs.sourceKey, 'thread:4016602'))
  return row
}

async function feedRow(tx: Db) {
  const match = matchPatchNoteTitle('0.5.5h Patch Notes')
  if (match === null) throw new Error('title')
  const { ctx } = context(tx)
  await storePatchNote(
    tx,
    {
      threadId: 4016602,
      host: 'www.pathofexile.com',
      title: '0.5.5h Patch Notes',
      match,
      time: new Date('2026-11-17T23:23:33Z'),
      dateOnly: false,
      poster: 'Synthetic_GGG',
      postId: 26893395,
      via: 'gggtracker',
      forumId: 2212,
      forumName: 'Early Access Patch Notes',
      pinned: false,
      format: 'html',
      body: '<p>Feed text.</p>',
      fetchedAt: new Date(),
    },
    { log: ctx.logger, run: ctx.run },
  )
}

describe('patch-notes-paste job', () => {
  test('K1: a pasted html note is stored as a paste and returns its outcome', async () => {
    await withRollback(db, async tx => {
      const hash = await put(tx, HTML)
      const { ctx } = context(tx)
      const result = await storePastedNote(data(hash), ctx)
      const row = await stored(tx)
      expect(result).toEqual({ outcome: 'inserted', docId: row?.id })
      expect(row).toMatchObject({
        kind: 'patch_note',
        url: 'https://www.pathofexile.com/forum/view-thread/4016602',
        publishedAt: new Date('2026-11-17T23:23:33Z'),
        meta: { via: 'paste', postId: null, pinned: false, label: '0.5.5h' },
      })
      expect(row?.body).toContain('- Pasted change.')
      const { run } = await ctx.closeRun()
      expect(run).toMatchObject({
        rawHash: hash,
        sourceVersion: '0.5.5h',
        upserted: 1,
      })
    })
  })

  test('K2: a markdown note is stored as given', async () => {
    await withRollback(db, async tx => {
      const markdown = '### 0.5.5h Patch Notes\n\n- Pasted <b>as is</b>.'
      const hash = await put(tx, markdown, 'markdown')
      await storePastedNote(data(hash, { format: 'markdown' }), context(tx).ctx)
      expect((await stored(tx))?.body).toBe(markdown)
    })
  })

  test('K3: a raw hash not in the store fails before any write', async () => {
    await withRollback(db, async tx => {
      const missing = sha256Hex(Buffer.from('never put'))
      await expect(
        storePastedNote(data(missing), context(tx).ctx),
      ).rejects.toBeInstanceOf(RawObjectMissingError)
      expect(await stored(tx)).toBeUndefined()
    })
  })

  test('K4: a paste over a feed row without replace is refused', async () => {
    await withRollback(db, async tx => {
      await feedRow(tx)
      const before = await stored(tx)
      const hash = await put(tx, HTML)
      await expect(
        storePastedNote(data(hash), context(tx).ctx),
      ).rejects.toBeInstanceOf(PasteRefusedError)
      expect(await stored(tx)).toEqual(before)
    })
  })

  test('K5: a paste with replace is stored pinned', async () => {
    await withRollback(db, async tx => {
      await feedRow(tx)
      const hash = await put(tx, HTML)
      await storePastedNote(data(hash, { replace: true }), context(tx).ctx)
      expect((await stored(tx))?.meta).toMatchObject({
        via: 'paste',
        pinned: true,
      })
    })
  })

  test('K6: a date-only paste of a release gives an estimated version date', async () => {
    await withRollback(db, async tx => {
      const hash = await put(tx, '<h3>0.9.0 Patch Notes</h3><p>Pasted.</p>')
      await storePastedNote(
        data(hash, {
          title: '0.9.0 Patch Notes',
          date: '2026-12-11T00:00:00Z',
          dateOnly: true,
        }),
        context(tx).ctx,
      )
      const [row] = await tx
        .select()
        .from(gameVersions)
        .where(eq(gameVersions.version, '0.9.0'))
      expect(row).toMatchObject({
        releasedAt: new Date('2026-12-11T00:00:00Z'),
        releasedAtEstimated: true,
      })
    })
  })
})

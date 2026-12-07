import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createLogger,
  loadDatabaseConfig,
  loadEnvFile,
  parseGameVersion,
} from '@poe2/core'
import {
  docChunks,
  docs,
  ensureGameVersion,
  gameVersions,
  type Db,
} from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { asc, eq } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { matchPatchNoteTitle } from './rules.ts'
import { PasteRefusedError, storePatchNote, type PatchNote } from './store.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const log = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const POST_TIME = new Date('2026-09-02T19:00:00Z')
const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, 'fixtures', 'html', name), 'utf8')

type Event = { level: string; step: string; message: string }

function recorder() {
  const events: Event[] = []
  const protectedTexts: string[] = []
  return {
    events,
    protectedTexts,
    context: {
      log,
      run: {
        event: (level: string, step: string, message: string) => {
          events.push({ level, step, message })
          return Promise.resolve()
        },
        protect: (text: string) => {
          protectedTexts.push(text)
        },
      },
    },
  }
}

function note(title: string, overrides: Partial<PatchNote> = {}): PatchNote {
  const match = matchPatchNoteTitle(title)
  if (match === null) throw new Error(`not a patch-note title: ${title}`)
  return {
    threadId: 4016601,
    host: 'www.pathofexile.com',
    title,
    match,
    time: POST_TIME,
    dateOnly: false,
    poster: 'Synthetic_GGG',
    postId: 26893395,
    via: 'gggtracker',
    forumId: 2212,
    forumName: 'Early Access Patch Notes',
    pinned: false,
    format: 'html',
    body: `<h3>${title}</h3><br/><ul><li>Synthetic change.</li></ul>`,
    fetchedAt: new Date('2026-12-07T00:00:00Z'),
    ...overrides,
  }
}

async function version(tx: Db, label: string) {
  const [row] = await tx
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, parseGameVersion(label).version))
  return row
}

async function stored(tx: Db, threadId = 4016601) {
  const [row] = await tx
    .select()
    .from(docs)
    .where(eq(docs.sourceKey, `thread:${String(threadId)}`))
  return row
}

async function chunks(tx: Db, docId: string) {
  return tx
    .select()
    .from(docChunks)
    .where(eq(docChunks.docId, docId))
    .orderBy(asc(docChunks.ordinal))
}

async function seed(tx: Db, label: string, at: Date, estimated: boolean) {
  await ensureGameVersion(tx, label, { releasedAt: at, estimated, log })
}

describe('storePatchNote: versions', () => {
  test('V1: a 0.5.5 Patch Notes post for a new version creates it with the post date, confirmed', async () => {
    await withRollback(db, async tx => {
      const { context } = recorder()
      const result = await storePatchNote(
        tx,
        note('0.5.5 Patch Notes'),
        context,
      )
      const row = await version(tx, '0.5.5')
      expect(row?.releasedAt).toEqual(POST_TIME)
      expect(row?.releasedAtEstimated).toBe(false)
      expect(result).toMatchObject({
        outcome: 'inserted',
        gameVersion: '0.5.5',
        versionRefused: null,
      })
      expect((await stored(tx))?.gameVersionId).toBe(row?.id)
    })
  })

  test('V2: a release note confirms an estimated date', async () => {
    await withRollback(db, async tx => {
      await seed(tx, '0.5.5', new Date('2026-08-01T00:00:00Z'), true)
      await storePatchNote(tx, note('0.5.5 Patch Notes'), recorder().context)
      const row = await version(tx, '0.5.5')
      expect(row?.releasedAt).toEqual(POST_TIME)
      expect(row?.releasedAtEstimated).toBe(false)
    })
  })

  test('V3: a confirmed date is never moved by a note', async () => {
    await withRollback(db, async tx => {
      const confirmed = new Date('2026-09-01T00:00:00Z')
      await seed(tx, '0.5.5', confirmed, false)
      const result = await storePatchNote(
        tx,
        note('0.5.5 Patch Notes'),
        recorder().context,
      )
      expect((await version(tx, '0.5.5'))?.releasedAt).toEqual(confirmed)
      expect(result.gameVersion).toBe('0.5.5')
    })
  })

  test('a 0.5.5h note is a patch_note row with its thread URL, post time, label 0.5.5h and version 0.5.5', async () => {
    await withRollback(db, async tx => {
      await seed(tx, '0.5.5', new Date('2026-08-29T00:00:00Z'), false)
      const before = await version(tx, '0.5.5')
      await storePatchNote(tx, note('0.5.5h Patch Notes'), recorder().context)
      const row = await stored(tx)
      expect(row).toMatchObject({
        kind: 'patch_note',
        source: 'poe-forum',
        sourceKey: 'thread:4016601',
        title: '0.5.5h Patch Notes',
        url: 'https://www.pathofexile.com/forum/view-thread/4016601',
        author: 'Synthetic_GGG',
        language: 'en',
        publishedAt: POST_TIME,
        gameVersionId: before?.id,
        meta: {
          postId: 26893395,
          via: 'gggtracker',
          forumId: 2212,
          forumName: 'Early Access Patch Notes',
          label: '0.5.5h',
          pinned: false,
        },
      })
      expect(await version(tx, '0.5.5')).toEqual(before)
    })
  })

  test('a letter patch before its release stores no version and creates none', async () => {
    await withRollback(db, async tx => {
      const { context, events } = recorder()
      const result = await storePatchNote(
        tx,
        note('1.0.0b Patch Notes'),
        context,
      )
      expect(result.gameVersion).toBeNull()
      expect((await stored(tx))?.gameVersionId).toBeNull()
      expect(await version(tx, '1.0.0')).toBeUndefined()
      expect(events).toEqual([
        {
          level: 'warn',
          step: 'version',
          message: 'version 1.0.0 not stored yet',
        },
      ])
    })
  })

  test('V6: a hotfix looks the version up and creates none', async () => {
    await withRollback(db, async tx => {
      await seed(tx, '0.5.5', new Date('2026-08-29T00:00:00Z'), false)
      const before = await version(tx, '0.5.5')
      const result = await storePatchNote(
        tx,
        note('0.5.5 Hotfix 10'),
        recorder().context,
      )
      expect(result.gameVersion).toBe('0.5.5')
      expect(await version(tx, '0.5.5')).toEqual(before)
    })
  })

  test('V7: a restart of a version not stored creates none', async () => {
    await withRollback(db, async tx => {
      const result = await storePatchNote(
        tx,
        note('0.5.3 Restart'),
        recorder().context,
      )
      expect(result.gameVersion).toBeNull()
      expect(await version(tx, '0.5.3')).toBeUndefined()
    })
  })

  test('V8: a refused confirmed date still stores the note and names the version', async () => {
    await withRollback(db, async tx => {
      await seed(tx, '0.5.4', new Date('2026-09-10T00:00:00Z'), false)
      const { context, events } = recorder()
      const result = await storePatchNote(
        tx,
        note('0.5.5 Patch Notes'),
        context,
      )
      expect(result).toMatchObject({
        outcome: 'inserted',
        gameVersion: null,
        versionRefused: '0.5.5',
      })
      expect(await stored(tx)).toBeDefined()
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ level: 'error', step: 'version' })
      expect(events[0]?.message).toContain('0.5.5')
      expect(events[0]?.message).toContain('pnpm game-version:set')
    })
  })

  test('V8b: a refused confirmed date links the note to the stored version', async () => {
    await withRollback(db, async tx => {
      await seed(tx, '0.5.4', new Date('2026-09-10T00:00:00Z'), false)
      await seed(tx, '0.5.5', new Date('2026-09-20T00:00:00Z'), true)
      const result = await storePatchNote(
        tx,
        note('0.5.5 Patch Notes'),
        recorder().context,
      )
      expect(result).toMatchObject({
        gameVersion: '0.5.5',
        versionRefused: '0.5.5',
      })
      expect((await stored(tx))?.gameVersionId).toBe(
        (await version(tx, '0.5.5'))?.id,
      )
    })
  })

  test('V9: Content Update 0.5.0 confirms 0.5.0', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(
        tx,
        note('Content Update 0.5.0 — Path of Exile 2: Return of the Ancients'),
        recorder().context,
      )
      expect(await version(tx, '0.5.0')).toMatchObject({
        releasedAt: POST_TIME,
        releasedAtEstimated: false,
      })
    })
  })

  test('V10: 1.0 Patch Notes creates 1.0.0, confirmed', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(tx, note('1.0 Patch Notes'), recorder().context)
      expect(await version(tx, '1.0.0')).toMatchObject({
        releasedAtEstimated: false,
      })
    })
  })
})

describe('storePatchNote: rows and chunks', () => {
  test('a stored patch note is split into chunks by its headings', async () => {
    await withRollback(db, async tx => {
      const { docId } = await storePatchNote(
        tx,
        note('0.5.1 Patch Notes', { body: fixture('strong-line-note.html') }),
        recorder().context,
      )
      const rows = await chunks(tx, docId)
      expect(rows.map(row => row.headingPath)).toEqual([
        '0.5.1 Patch Notes',
        'Endgame Changes',
        'Player Changes',
        'Bug Fixes',
      ])
      expect(rows[1]?.text).toContain('Synthetic endgame change.')
    })
  })

  test('V11: the same note twice is unchanged the second time', async () => {
    await withRollback(db, async tx => {
      const first = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes'),
        recorder().context,
      )
      const before = await stored(tx)
      const ids = (await chunks(tx, first.docId)).map(row => row.id)
      const second = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes'),
        recorder().context,
      )
      expect(second.outcome).toBe('unchanged')
      expect((await stored(tx))?.updatedAt).toEqual(before?.updatedAt)
      expect((await chunks(tx, first.docId)).map(row => row.id)).toEqual(ids)
    })
  })

  test('V12: an edited body updates the row and replaces the chunks', async () => {
    await withRollback(db, async tx => {
      const first = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes'),
        recorder().context,
      )
      const edited = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes', {
          body: '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Edited change.</li></ul>',
        }),
        recorder().context,
      )
      expect(edited.outcome).toBe('updated')
      const rows = await chunks(tx, first.docId)
      expect(rows.map(row => row.text).join('\n')).toContain('Edited change.')
      expect(rows.map(row => row.text).join('\n')).not.toContain(
        'Synthetic change.',
      )
    })
  })

  test('V13: an edited title updates the row and keeps the chunks', async () => {
    await withRollback(db, async tx => {
      const body = '<h3>Section</h3><br/><ul><li>Synthetic change.</li></ul>'
      const first = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes', { body }),
        recorder().context,
      )
      const ids = (await chunks(tx, first.docId)).map(row => row.id)
      const edited = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes (updated)', { body }),
        recorder().context,
      )
      expect(edited.outcome).toBe('updated')
      expect((await stored(tx))?.title).toBe('0.5.5h Patch Notes (updated)')
      expect((await chunks(tx, first.docId)).map(row => row.id)).toEqual(ids)
    })
  })
})

describe('storePatchNote: feed and paste on one row', () => {
  const paste = (title: string, overrides: Partial<PatchNote> = {}) =>
    note(title, {
      via: 'paste',
      postId: null,
      poster: null,
      forumId: null,
      forumName: null,
      ...overrides,
    })

  test('V14: the feed note replaces a plain pasted row of the same thread', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(tx, paste('0.5.5h Patch Notes'), recorder().context)
      const result = await storePatchNote(
        tx,
        note('0.5.5h Patch Notes'),
        recorder().context,
      )
      expect(result.outcome).toBe('updated')
      expect((await stored(tx))?.meta).toMatchObject({ via: 'gggtracker' })
      const rows = await tx
        .select()
        .from(docs)
        .where(eq(docs.sourceKey, 'thread:4016601'))
      expect(rows).toHaveLength(1)
    })
  })

  test('V15: a paste over a feed row is refused without --replace, before any write', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(tx, note('0.5.5h Patch Notes'), recorder().context)
      const before = await stored(tx)
      await expect(
        storePatchNote(
          tx,
          paste('0.5.5h Patch Notes', { body: '<p>Mine.</p>' }),
          recorder().context,
        ),
      ).rejects.toBeInstanceOf(PasteRefusedError)
      expect(await stored(tx)).toEqual(before)
    })
  })

  test('V16: a paste with --replace over a feed row is stored pinned', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(tx, note('0.5.5h Patch Notes'), recorder().context)
      const result = await storePatchNote(
        tx,
        paste('0.5.5h Patch Notes', { body: '<p>Mine.</p>', pinned: true }),
        recorder().context,
      )
      expect(result.outcome).toBe('updated')
      expect((await stored(tx))?.meta).toMatchObject({
        via: 'paste',
        pinned: true,
      })
    })
  })

  test('V17: a second plain paste over a pasted row is allowed', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(tx, paste('0.5.5h Patch Notes'), recorder().context)
      const result = await storePatchNote(
        tx,
        paste('0.5.5h Patch Notes', { body: '<p>Second.</p>' }),
        recorder().context,
      )
      expect(result.outcome).toBe('updated')
    })
  })

  test('V20: a plain paste over a pinned paste keeps the pin', async () => {
    await withRollback(db, async tx => {
      await storePatchNote(
        tx,
        paste('0.5.5h Patch Notes', { pinned: true }),
        recorder().context,
      )
      await storePatchNote(
        tx,
        paste('0.5.5h Patch Notes', { body: '<p>Second.</p>' }),
        recorder().context,
      )
      expect((await stored(tx))?.meta).toMatchObject({
        via: 'paste',
        pinned: true,
      })
    })
  })

  test('V21: a pasted note protects its converted text; a feed note does not', async () => {
    await withRollback(db, async tx => {
      const pasted = recorder()
      await storePatchNote(
        tx,
        paste('0.5.5h Patch Notes', {
          body: '<p>Pasted <b>bold</b> text.</p>',
        }),
        pasted.context,
      )
      expect(pasted.protectedTexts).toContain('Pasted **bold** text.')
      const fed = recorder()
      await storePatchNote(
        tx,
        note('0.5.5h Patch Notes', { threadId: 4016604 }),
        fed.context,
      )
      expect(fed.protectedTexts).toEqual([])
    })
  })

  test('a date-only paste of a release gives an estimated date the feed then confirms', async () => {
    await withRollback(db, async tx => {
      const dec11 = new Date('2026-12-11T00:00:00Z')
      await storePatchNote(
        tx,
        paste('1.0 Patch Notes', { time: dec11, dateOnly: true }),
        recorder().context,
      )
      expect(await version(tx, '1.0.0')).toMatchObject({
        releasedAt: dec11,
        releasedAtEstimated: true,
      })
      expect((await stored(tx))?.gameVersionId).toBe(
        (await version(tx, '1.0.0'))?.id,
      )

      const posted = new Date('2026-12-11T19:00:00-08:00')
      const result = await storePatchNote(
        tx,
        note('1.0 Patch Notes', { time: posted }),
        recorder().context,
      )
      expect(await version(tx, '1.0.0')).toMatchObject({
        releasedAt: new Date('2026-12-12T03:00:00Z'),
        releasedAtEstimated: false,
      })
      expect(result.outcome).toBe('updated')
      expect((await stored(tx))?.meta).toMatchObject({ via: 'gggtracker' })
    })
  })
})

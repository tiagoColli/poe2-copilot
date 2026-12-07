import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '@poe2/core'
import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { Db } from './client.ts'
import {
  deleteMissingDocs,
  DocStoreError,
  upsertDoc,
  type DocInput,
} from './docs.ts'
import { setGameVersion } from './game-versions.ts'
import { docChunks, docs } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const longAgo = new Date('2000-01-01T00:00:00Z')
const fixtures = join(import.meta.dirname, 'fixtures', 'knowledge')
const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const note: DocInput = {
  kind: 'note',
  source: 'kb',
  sourceKey: 'a.md',
  title: 'Flasks',
  language: 'en',
  fetchedAt: new Date('2026-12-06T00:00:00Z'),
  body: '# Flasks\n\nIntro.\n\n## Life\n\nLife flasks.\n\n## Mana\n\nMana flasks.\n',
}

async function storedDoc(tx: Db, sourceKey = 'a.md', source = 'kb') {
  const [row] = await tx
    .select()
    .from(docs)
    .where(sql`${docs.source} = ${source} and ${docs.sourceKey} = ${sourceKey}`)
  if (row === undefined) throw new Error(`no doc ${source}/${sourceKey}`)
  return row
}

async function storedChunks(tx: Db, docId: string) {
  return tx
    .select()
    .from(docChunks)
    .where(eq(docChunks.docId, docId))
    .orderBy(asc(docChunks.ordinal))
}

async function backdate(tx: Db): Promise<void> {
  for (const table of [docs, docChunks]) {
    await tx.execute(
      sql`update ${table} set updated_at = ${longAgo.toISOString()}`,
    )
  }
}

async function countDocs(tx: Db, source: string): Promise<number> {
  return tx.$count(docs, eq(docs.source, source))
}

function outline(
  rows: { ordinal: number; headingPath: string; text: string }[],
) {
  return rows.map(row => ({
    ordinal: row.ordinal,
    headingPath: row.headingPath,
    firstLine: row.text.split('\n')[0],
  }))
}

describe('upsertDoc', () => {
  test('upserting the same source and source_key twice gives one row', async () => {
    await withRollback(db, async tx => {
      const first = await upsertDoc(tx, note)
      expect(first).toMatchObject({ outcome: 'inserted', chunksWritten: 3 })
      expect(
        (await storedChunks(tx, first.doc.id)).map(row => row.ordinal),
      ).toEqual([0, 1, 2])
      await upsertDoc(tx, note)
      expect(await countDocs(tx, 'kb')).toBe(1)
    })
  })

  test('the returned doc leaves out the search vector', async () => {
    await withRollback(db, async tx => {
      const inserted = await upsertDoc(tx, note)
      const unchanged = await upsertDoc(tx, note)
      const updated = await upsertDoc(tx, { ...note, title: 'Other' })
      for (const result of [inserted, unchanged, updated]) {
        expect(result.doc).not.toHaveProperty('search')
      }
    })
  })

  test('an unchanged upsert writes nothing: updated_at, fetched_at and status stay', async () => {
    await withRollback(db, async tx => {
      const { doc } = await upsertDoc(tx, note)
      await backdate(tx)
      const before = await storedDoc(tx)
      const chunksBefore = await storedChunks(tx, doc.id)

      const returned: Partial<typeof before> = { ...before }
      delete returned.search
      const again = await upsertDoc(tx, note)
      expect(again).toEqual({
        doc: returned,
        outcome: 'unchanged',
        chunksWritten: 0,
      })
      const later = await upsertDoc(tx, {
        ...note,
        fetchedAt: new Date('2026-12-20T00:00:00Z'),
        status: 'reviewed',
      })
      expect(later.outcome).toBe('unchanged')
      expect(await storedDoc(tx)).toEqual(before)
      expect(await storedChunks(tx, doc.id)).toEqual(chunksBefore)
    })
  })

  test('a changed upsert updates the row and returns outcome updated', async () => {
    await withRollback(db, async tx => {
      await upsertDoc(tx, note)
      await backdate(tx)
      const before = await storedDoc(tx)
      const result = await upsertDoc(tx, { ...note, summary: 'About flasks.' })
      expect(result.outcome).toBe('updated')
      const after = await storedDoc(tx)
      expect(after).toMatchObject({ id: before.id, summary: 'About flasks.' })
      expect(after.contentHash).not.toBe(before.contentHash)
      expect(after.updatedAt).not.toEqual(longAgo)
    })
  })

  test('a title-only change updates the doc and keeps its chunks', async () => {
    await withRollback(db, async tx => {
      const { doc } = await upsertDoc(tx, note)
      await backdate(tx)
      const chunksBefore = await storedChunks(tx, doc.id)
      const result = await upsertDoc(tx, { ...note, title: 'Flasks (new)' })
      expect(result).toMatchObject({ outcome: 'updated', chunksWritten: 0 })
      expect(await storedChunks(tx, doc.id)).toEqual(chunksBefore)
    })
  })

  test('a changed body replaces the doc’s chunks', async () => {
    await withRollback(db, async tx => {
      const { doc } = await upsertDoc(tx, note)
      const idsBefore = (await storedChunks(tx, doc.id)).map(row => row.id)
      const result = await upsertDoc(tx, {
        ...note,
        body: (note.body ?? '').replace(
          'Mana flasks.',
          'Mana flasks recover less.',
        ),
      })
      expect(result).toMatchObject({ outcome: 'updated', chunksWritten: 3 })
      const after = await storedChunks(tx, doc.id)
      expect(after.map(row => row.ordinal)).toEqual([0, 1, 2])
      expect(after.at(-1)?.text).toBe('Mana flasks recover less.')
      for (const row of after) expect(idsBefore).not.toContain(row.id)
    })
  })

  test('a language change rewrites the chunks with the new language', async () => {
    await withRollback(db, async tx => {
      const { doc } = await upsertDoc(tx, note)
      const result = await upsertDoc(tx, { ...note, language: 'pt-BR' })
      expect(result).toMatchObject({ outcome: 'updated', chunksWritten: 3 })
      expect(result.doc.language).toBe('pt')
      expect((await storedChunks(tx, doc.id)).map(row => row.language)).toEqual(
        ['pt', 'pt', 'pt'],
      )
    })
  })

  test('a stale doc stays stale while its content is unchanged', async () => {
    await withRollback(db, async tx => {
      await upsertDoc(tx, note)
      await tx.update(docs).set({ status: 'stale' })
      const result = await upsertDoc(tx, note)
      expect(result.outcome).toBe('unchanged')
      expect((await storedDoc(tx)).status).toBe('stale')
    })
  })

  test('changed content resets status to unreviewed, or to the status passed', async () => {
    await withRollback(db, async tx => {
      await upsertDoc(tx, note)
      await tx.update(docs).set({ status: 'stale' })
      await upsertDoc(tx, { ...note, body: 'Changed.' })
      expect((await storedDoc(tx)).status).toBe('unreviewed')

      await tx.update(docs).set({ status: 'stale' })
      await upsertDoc(tx, {
        ...note,
        body: 'Changed again.',
        status: 'reviewed',
      })
      expect((await storedDoc(tx)).status).toBe('reviewed')
    })
  })

  test('a video is chunked from its summary, with its language', async () => {
    await withRollback(db, async tx => {
      const result = await upsertDoc(tx, {
        kind: 'video',
        source: 'youtube',
        sourceKey: 'abc',
        title: 'Build guide',
        language: 'pt',
        fetchedAt: note.fetchedAt,
        summary: '## Passivas\n\nResumo das passivas.\n',
      })
      expect(result).toMatchObject({ outcome: 'inserted', chunksWritten: 1 })
      expect(await storedChunks(tx, result.doc.id)).toEqual([
        expect.objectContaining({
          headingPath: 'Passivas',
          text: 'Resumo das passivas.',
          language: 'pt',
        }),
      ])
    })
  })

  test('a guide link is stored with no chunk', async () => {
    await withRollback(db, async tx => {
      const result = await upsertDoc(tx, {
        kind: 'guide_link',
        source: 'guides',
        sourceKey: 'mobalytics/ice-nova',
        title: 'Ice Nova build',
        url: 'https://example.com/ice-nova',
        fetchedAt: note.fetchedAt,
      })
      expect(result).toMatchObject({ outcome: 'inserted', chunksWritten: 0 })
    })
  })

  test('a known game version is linked; an unknown one throws and writes nothing', async () => {
    await withRollback(db, async tx => {
      const { gameVersion } = await setGameVersion(
        tx,
        '96.0.0',
        new Date('2097-01-01T00:00:00Z'),
        silent,
      )
      const linked = await upsertDoc(tx, { ...note, gameVersion: '96.0.0' })
      expect(linked.doc.gameVersionId).toBe(gameVersion.id)

      const attempt = upsertDoc(tx, {
        ...note,
        sourceKey: 'b.md',
        gameVersion: '9.9.9',
      })
      await expect(attempt).rejects.toThrow(DocStoreError)
      await expect(attempt).rejects.toThrow('unknown game version "9.9.9"')
      expect(await countDocs(tx, 'kb')).toBe(1)
    })
  })

  test('a body with 14,000 sections, more than one insert can bind, gives 14,000 chunks, and a re-upsert is unchanged', async () => {
    await withRollback(db, async tx => {
      const body = Array.from(
        { length: 14_000 },
        (_, i) => `## Section ${String(i)}\n\nText ${String(i)}.\n`,
      ).join('\n')
      const input = { ...note, body }
      const first = await upsertDoc(tx, input)
      expect(first).toMatchObject({
        outcome: 'inserted',
        chunksWritten: 14_000,
      })
      expect(
        await tx.$count(docChunks, eq(docChunks.docId, first.doc.id)),
      ).toBe(14_000)
      expect((await upsertDoc(tx, input)).outcome).toBe('unchanged')
    })
  })
})

describe('fixtures', () => {
  test('the item-text-format note splits into the expected chunks', async () => {
    await withRollback(db, async tx => {
      const body = readFileSync(
        join(fixtures, 'note-item-text-format.md'),
        'utf8',
      )
      const title = 'Example note: reading a tagged item text'
      const { doc } = await upsertDoc(tx, {
        ...note,
        sourceKey: 'notes/mechanics/items-and-mods/item-text-format.md',
        title,
        body,
      })
      const chunks = await storedChunks(tx, doc.id)
      expect(outline(chunks)).toEqual([
        {
          ordinal: 0,
          headingPath: `${title} > Takeaway`,
          firstLine:
            'An example item text is a set of sections separated by `--------`:',
        },
        {
          ordinal: 1,
          headingPath: `${title} > Cited Findings`,
          firstLine: '- A synthetic example, written for this fixture:',
        },
        {
          ordinal: 2,
          headingPath: `${title} > Inferences`,
          firstLine:
            '- Parse each number token `V(a-b)` to get the value and its range, then strip the ranges to get the stat text.',
        },
        {
          ordinal: 3,
          headingPath: `${title} > Gaps`,
          firstLine: '- Not checked: how hidden modifiers appear in the text.',
        },
      ])
      expect(chunks[1]?.text).toContain(
        '# not a heading: this line is inside a code block',
      )
    })
  })

  test('the 0.5.x patch note splits into the expected chunks', async () => {
    await withRollback(db, async tx => {
      const body = readFileSync(join(fixtures, 'patch-note-0.5.x.md'), 'utf8')
      const title = '0.5.x Example Patch Notes'
      const { doc } = await upsertDoc(tx, {
        ...note,
        kind: 'patch_note',
        source: 'forum',
        sourceKey: 'patch-0.5.x',
        title,
        body,
      })
      expect(outline(await storedChunks(tx, doc.id))).toEqual([
        {
          ordinal: 0,
          headingPath: title,
          firstLine:
            'A synthetic patch note, shaped like a game patch note after its bold section lines are turned into headings.',
        },
        {
          ordinal: 1,
          headingPath: `${title} > Gameplay Changes`,
          firstLine: '- Moving while using a skill is slightly smoother.',
        },
        {
          ordinal: 2,
          headingPath: `${title} > Gameplay Changes > Skill Gems`,
          firstLine: '- Example Bolt now deals 10% more damage.',
        },
        {
          ordinal: 3,
          headingPath: `${title} > Gameplay Changes > Support Gems`,
          firstLine: '- Example Support now costs 5 less Spirit.',
        },
        {
          ordinal: 4,
          headingPath: `${title} > Bug Fixes`,
          firstLine:
            '- Fixed a bug where an example tooltip showed the wrong value.',
        },
      ])
    })
  })
})

describe('deleteMissingDocs', () => {
  async function seed(tx: Db, source: string, keys: string[]) {
    for (const sourceKey of keys) {
      await upsertDoc(tx, { ...note, source, sourceKey })
    }
  }

  test('deleteMissingDocs removes the source’s docs whose key is not kept, and their chunks', async () => {
    await withRollback(db, async tx => {
      await seed(tx, 'kb', ['a', 'b', 'c'])
      const gone = await storedDoc(tx, 'b')
      expect(await deleteMissingDocs(tx, 'kb', ['a', 'c'])).toEqual({
        deleted: 1,
      })
      expect(
        (await tx.select().from(docs).where(eq(docs.source, 'kb')))
          .map(row => row.sourceKey)
          .sort(),
      ).toEqual(['a', 'c'])
      expect(await storedChunks(tx, gone.id)).toEqual([])
    })
  })

  test('deleteMissingDocs leaves other sources alone', async () => {
    await withRollback(db, async tx => {
      await seed(tx, 'kb', ['a'])
      await seed(tx, 'forum', ['a', 'x'])
      expect(await deleteMissingDocs(tx, 'kb', ['a'])).toEqual({ deleted: 0 })
      expect(await countDocs(tx, 'forum')).toBe(2)
    })
  })

  test('a repeated kept key changes nothing', async () => {
    await withRollback(db, async tx => {
      await seed(tx, 'kb', ['a', 'b'])
      expect(await deleteMissingDocs(tx, 'kb', ['a', 'a', 'b'])).toEqual({
        deleted: 0,
      })
    })
  })

  test('deleteMissingDocs keeps 2,000 keys in one array parameter', async () => {
    await withRollback(db, async tx => {
      const keys = Array.from({ length: 2000 }, (_, i) => `k${String(i)}`)
      await tx.insert(docs).values(
        keys.map(sourceKey => ({
          kind: 'note' as const,
          source: 'bulk',
          sourceKey,
          title: sourceKey,
          fetchedAt: note.fetchedAt,
          contentHash: 'hash',
        })),
      )
      const unknown = Array.from({ length: 68_000 }, (_, i) => `x${String(i)}`)
      expect(
        await deleteMissingDocs(tx, 'bulk', [...keys, ...unknown]),
      ).toEqual({ deleted: 0 })
      expect(await countDocs(tx, 'bulk')).toBe(2000)
    })
  })

  test('deleteMissingDocs with allowEmpty deletes every doc of the source', async () => {
    await withRollback(db, async tx => {
      await seed(tx, 'kb', ['a', 'b'])
      expect(
        await deleteMissingDocs(tx, 'kb', [], { allowEmpty: true }),
      ).toEqual({ deleted: 2 })
    })
  })

  test('deleteMissingDocs refuses an empty key list', async () => {
    await expect(deleteMissingDocs(db, 'kb', [])).rejects.toThrow(DocStoreError)
  })
})

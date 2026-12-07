import { eq, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import { docChunks, docMentions, docs, gameVersions } from './schema/index.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

type DocRow = typeof docs.$inferInsert

let counter = 0

function doc(fields: Partial<DocRow>): DocRow {
  counter += 1
  return {
    kind: 'note',
    source: 'schema-test',
    sourceKey: `key-${String(counter)}`,
    title: 'Untitled',
    fetchedAt: new Date('2026-12-06T00:00:00Z'),
    contentHash: 'hash',
    ...fields,
  }
}

async function insertDoc(tx: Db, fields: Partial<DocRow>) {
  const [row] = await tx.insert(docs).values(doc(fields)).returning()
  if (row === undefined) throw new Error('no row')
  return row
}

async function refused(tx: Db, fields: Partial<DocRow>) {
  return tx
    .transaction(inner => insertDoc(inner, fields))
    .then(
      () => undefined,
      (error: unknown) => (error as { cause?: unknown }).cause,
    )
}

async function found(
  tx: Db,
  table: typeof docs | typeof docChunks,
  config: string,
  query: string,
): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(
    sql`select id from ${table} where search @@ to_tsquery(${config}::regconfig, ${query}) order by id`,
  )
  return rows.rows.map(row => row.id)
}

describe('constraints', () => {
  test('a guide_link with a body violates docs_guide_link_no_text', async () => {
    await withRollback(db, async tx => {
      expect(
        await refused(tx, { kind: 'guide_link', body: 'text' }),
      ).toMatchObject({ code: '23514', constraint: 'docs_guide_link_no_text' })
    })
  })

  test('a guide_link with a summary violates docs_guide_link_no_text', async () => {
    await withRollback(db, async tx => {
      expect(
        await refused(tx, { kind: 'guide_link', summary: 'text' }),
      ).toMatchObject({ code: '23514', constraint: 'docs_guide_link_no_text' })
      const link = await insertDoc(tx, {
        kind: 'guide_link',
        url: 'https://example.com/guide',
      })
      expect(link.kind).toBe('guide_link')
    })
  })

  test('a video with a body violates docs_video_no_body; with only a summary it is stored', async () => {
    await withRollback(db, async tx => {
      expect(
        await refused(tx, { kind: 'video', body: 'transcript' }),
      ).toMatchObject({ code: '23514', constraint: 'docs_video_no_body' })
      const video = await insertDoc(tx, { kind: 'video', summary: 'summary' })
      expect(video.summary).toBe('summary')
    })
  })

  test('a doc with an unknown kind or status is refused by its check', async () => {
    await withRollback(db, async tx => {
      expect(
        await refused(tx, { kind: 'tweet' as DocRow['kind'] }),
      ).toMatchObject({ code: '23514', constraint: 'docs_kind_check' })
      expect(
        await refused(tx, { status: 'deleted' as DocRow['status'] }),
      ).toMatchObject({ code: '23514', constraint: 'docs_status_check' })
    })
  })

  test('a language that is not a 2 or 3 letter code is refused', async () => {
    await withRollback(db, async tx => {
      for (const language of ['pt-BR', 'EN', 'english']) {
        expect(await refused(tx, { language })).toMatchObject({
          code: '23514',
          constraint: 'docs_language_check',
        })
      }
    })
  })

  test('the same source and source_key twice is refused', async () => {
    await withRollback(db, async tx => {
      await insertDoc(tx, { sourceKey: 'same' })
      expect(await refused(tx, { sourceKey: 'same' })).toMatchObject({
        code: '23505',
        constraint: 'docs_source_sourceKey_unique',
      })
    })
  })

  test('a chunk language that is not a 2 or 3 letter code is refused', async () => {
    await withRollback(db, async tx => {
      const row = await insertDoc(tx, {})
      const cause = await tx
        .transaction(inner =>
          inner.insert(docChunks).values({
            docId: row.id,
            ordinal: 0,
            headingPath: '',
            text: 'x',
            language: 'EN',
          }),
        )
        .then(
          () => undefined,
          (error: unknown) => (error as { cause?: unknown }).cause,
        )
      expect(cause).toMatchObject({
        code: '23514',
        constraint: 'doc_chunks_language_check',
      })
    })
  })
})

describe('full-text search', () => {
  test("an English doc is found by 'bleed' with the english config and its chunk too", async () => {
    await withRollback(db, async tx => {
      const row = await insertDoc(tx, {
        language: 'en',
        title: 'Bleeding changes',
      })
      const [chunk] = await tx
        .insert(docChunks)
        .values({
          docId: row.id,
          ordinal: 0,
          headingPath: 'Ailments',
          text: 'Bleeding deals more damage while moving.',
          language: 'en',
        })
        .returning()
      expect(await found(tx, docs, 'english', 'bleed')).toEqual([row.id])
      expect(await found(tx, docChunks, 'english', 'bleed')).toEqual([
        chunk?.id,
      ])
    })
  })

  test("a Portuguese doc is found by 'recupera' with the portuguese config; the same text stored as en is not", async () => {
    await withRollback(db, async tx => {
      const pt = await insertDoc(tx, {
        language: 'pt',
        title: 'Frascos',
        summary: 'Os frascos recuperam vida',
      })
      await insertDoc(tx, {
        language: 'en',
        title: 'Frascos',
        summary: 'Os frascos recuperam vida',
      })
      expect(await found(tx, docs, 'portuguese', 'recupera')).toEqual([pt.id])
    })
  })

  test("a doc with no language is indexed with simple ('bleeding' is not stemmed)", async () => {
    await withRollback(db, async tx => {
      const none = await insertDoc(tx, { title: 'Bleeding changes' })
      const other = await insertDoc(tx, {
        language: 'fil',
        title: 'Bleeding changes',
      })
      expect(await found(tx, docs, 'english', 'bleed')).toEqual([])
      expect(await found(tx, docs, 'simple', 'bleeding')).toEqual(
        [none.id, other.id].sort(),
      )
    })
  })

  test('title weighs A and summary B', async () => {
    await withRollback(db, async tx => {
      const row = await insertDoc(tx, {
        language: 'en',
        title: 'Bleeding',
        summary: 'Poison',
      })
      const [stored] = await tx
        .select({ search: docs.search })
        .from(docs)
        .where(eq(docs.id, row.id))
      expect(stored?.search).toBe("'bleed':1A 'poison':2B")
    })
  })
})

describe('doc_mentions and deletes', () => {
  test('doc_mentions is empty after migrate', async () => {
    expect(await db.$count(docMentions)).toBe(0)
  })

  test('deleting a doc removes its chunks and their mentions', async () => {
    await withRollback(db, async tx => {
      const row = await insertDoc(tx, {})
      const [chunk] = await tx
        .insert(docChunks)
        .values({ docId: row.id, ordinal: 0, headingPath: '', text: 'x' })
        .returning()
      if (chunk === undefined) throw new Error('no chunk')
      await tx
        .insert(docMentions)
        .values({ chunkId: chunk.id, refTable: 'ref_mods', refKey: 'Life1' })
      expect(
        await tx.$count(docMentions, eq(docMentions.chunkId, chunk.id)),
      ).toBe(1)
      await tx.delete(docs).where(eq(docs.id, row.id))
      expect(await tx.$count(docChunks, eq(docChunks.docId, row.id))).toBe(0)
      expect(
        await tx.$count(docMentions, eq(docMentions.chunkId, chunk.id)),
      ).toBe(0)
    })
  })

  test('deleting a game version a doc points at fails', async () => {
    await withRollback(db, async tx => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('game_versions'))`,
      )
      const [version] = await tx
        .insert(gameVersions)
        .values({
          version: '97.0.0',
          releasedAt: new Date('2098-01-01T00:00:00Z'),
        })
        .returning()
      if (version === undefined) throw new Error('no version')
      await insertDoc(tx, { gameVersionId: version.id })
      const cause = await tx
        .transaction(inner =>
          inner.delete(gameVersions).where(eq(gameVersions.id, version.id)),
        )
        .then(
          () => undefined,
          (error: unknown) => (error as { cause?: unknown }).cause,
        )
      expect(cause).toMatchObject({
        code: '23001',
        constraint: 'docs_game_version_id_game_versions_id_fk',
      })
    })
  })
})

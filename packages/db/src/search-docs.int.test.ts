import { createLogger } from '@poe2/core'
import { sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { Db } from './client.ts'
import { upsertDoc, type DocInput } from './docs.ts'
import { docChunks } from './schema/doc-chunks.ts'
import { setGameVersion } from './game-versions.ts'
import {
  buildQueries,
  chunkHits,
  MAX_META_CHARS,
  searchDocs,
  splitQuestion,
  type SearchDocsParams,
} from './search-docs.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const fetchedAt = new Date('2026-12-06T00:00:00Z')

function doc(title: string, overrides: Partial<DocInput> = {}): DocInput {
  return {
    kind: 'note',
    source: 'kb',
    sourceKey: title,
    title,
    language: 'en',
    fetchedAt,
    body: `# ${title}\n\nbreach`,
    ...overrides,
  }
}

async function store(tx: Db, ...inputs: DocInput[]): Promise<void> {
  for (const input of inputs) await upsertDoc(tx, input)
}

async function releases(tx: Db, ...labels: string[]): Promise<void> {
  for (const [index, label] of labels.entries()) {
    const releasedAt = new Date(Date.UTC(2026, 0, 1 + index))
    await setGameVersion(tx, label, releasedAt, silent)
  }
}

async function search(
  tx: Db,
  query: string,
  extra: Partial<SearchDocsParams> = {},
) {
  return searchDocs(tx, { query, limit: 10, ...extra })
}

async function titles(
  tx: Db,
  query: string,
  extra: Partial<SearchDocsParams> = {},
): Promise<string[]> {
  const { results } = await search(tx, query, extra)
  return results.map(hit => hit.title)
}

function words(count: number, word = 'filler'): string {
  return Array.from({ length: count }, () => word).join(' ')
}

describe('searchDocs matching', () => {
  test('a stemmed word matches and an irregular form does not', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha', { body: '# Alpha\n\nFreeze buildup' }))
      expect(await titles(tx, 'freezing')).toEqual(['Alpha'])
      expect(await titles(tx, 'frozen')).toEqual([])
    })
  })

  test('any word matches, and a phrase needs its words together', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Alpha', { body: '# Alpha\n\ntrial of chaos' }),
        doc('Bravo', { body: '# Bravo\n\nchaos trial' }),
        doc('Charlie', { body: '# Charlie\n\nnerf' }),
      )
      expect(await titles(tx, 'nerf trial')).toHaveLength(3)
      expect(await titles(tx, '"trial of chaos"')).toEqual(['Alpha'])
    })
  })

  test('a Portuguese document is found through the portuguese config', async () => {
    await withRollback(db, async tx => {
      const text = '# Gelo\n\nO congelamento é um efeito'
      await store(
        tx,
        doc('Gelo', { language: 'pt', body: text }),
        doc('Ice', { language: 'en', body: text }),
      )
      expect(await titles(tx, 'congelando')).toEqual(['Gelo'])
    })
  })

  test('Portuguese rows are ranked and quoted with the portuguese config', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Curto', {
          language: 'pt',
          body: '# Curto\n\nO congelamento é rápido.',
          publishedAt: new Date('2026-01-01'),
        }),
        doc('Longo', {
          language: 'pt',
          body: `# Longo\n\nO congelamento ${words(300, 'monstro')}`,
          publishedAt: new Date('2026-06-01'),
        }),
      )
      const { results } = await search(tx, 'congelando')
      expect(results.map(hit => hit.title)).toEqual(['Curto', 'Longo'])
      expect(results[0]?.snippet).toContain('congelamento')
    })
  })

  test('a document with no language or another language is found by an exact word only', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Alpha', { language: null, body: '# Alpha\n\nfreezing buildup' }),
        doc('Bravo', { language: 'es', body: '# Bravo\n\nfreezing buildup' }),
      )
      expect((await titles(tx, 'freezing')).sort()).toEqual(['Alpha', 'Bravo'])
      expect(await titles(tx, 'freeze')).toEqual([])
    })
  })

  test('a question with a quote and a backslash runs and matches', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha'))
      expect(await titles(tx, "can't \\ breach")).toEqual(['Alpha'])
    })
  })

  test('a NUL in the question is a word break', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha'))
      expect(await titles(tx, 'zzz\u0000breach')).toEqual(['Alpha'])
    })
  })
})

describe('searchDocs filters', () => {
  test('kind keeps only that kind', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha'), doc('Bravo', { kind: 'patch_note' }))
      expect(await titles(tx, 'breach', { kind: 'note' })).toEqual(['Alpha'])
    })
  })

  test('gameVersion keeps only that version and leaves out unversioned documents', async () => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0', '0.5.3')
      await store(
        tx,
        doc('Old', { gameVersion: '0.5.0' }),
        doc('Mid', { gameVersion: '0.5.3' }),
        doc('None'),
      )
      expect(await titles(tx, 'breach', { gameVersion: '0.5.3' })).toEqual([
        'Mid',
      ])
    })
  })

  test('an unknown game version names the newest known one', async () => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0', '0.5.3')
      await expect(
        search(tx, 'breach', { gameVersion: '0.9.0' }),
      ).rejects.toMatchObject({
        name: 'UnknownGameVersionError',
        message: 'unknown game version "0.9.0"; the newest known is 0.5.3',
      })
    })
  })

  test('an unknown game version with no version stored says none is known', async () => {
    await withRollback(db, async tx => {
      await expect(
        search(tx, 'breach', { gameVersion: '0.5.0' }),
      ).rejects.toThrow('no game version is known yet')
    })
  })

  test('no stored version still searches, with null version facts', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha'))
      const { results, newestGameVersion } = await search(tx, 'breach')
      expect(newestGameVersion).toBeNull()
      expect(results[0]).toMatchObject({
        gameVersion: null,
        versionsBehind: null,
      })
    })
  })

  test('limit keeps the top documents of all matches', async () => {
    await withRollback(db, async tx => {
      for (const [month, filler] of [5, 50, 200, 400, 800].entries()) {
        await store(
          tx,
          doc(`Filler${String(filler)}`, {
            body: `# Doc\n\nbreach ${words(filler)}`,
            publishedAt: new Date(Date.UTC(2026, month)),
          }),
        )
      }
      expect(await titles(tx, 'breach', { limit: 2 })).toEqual([
        'Filler5',
        'Filler50',
      ])
    })
  })

  test('gameVersion and kind also filter documents found by title only', async () => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0', '0.5.3')
      const titleOnly = { body: '# Heading\n\nText.' }
      await store(
        tx,
        doc('Zorbax old', { ...titleOnly, gameVersion: '0.5.0' }),
        doc('Zorbax new', { ...titleOnly, gameVersion: '0.5.3' }),
        doc('Zorbax route', { kind: 'guide_link', body: null }),
      )
      expect(await titles(tx, 'zorbax', { gameVersion: '0.5.3' })).toEqual([
        'Zorbax new',
      ])
      expect((await titles(tx, 'zorbax', { kind: 'note' })).sort()).toEqual([
        'Zorbax new',
        'Zorbax old',
      ])
    })
  })
})

describe('searchDocs no result', () => {
  test('a question no document matches returns an empty list and the newest version', async () => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0')
      await store(tx, doc('Alpha'))
      expect(await search(tx, 'zzzz')).toEqual({
        results: [],
        newestGameVersion: '0.5.0',
      })
    })
  })

  test.each(['???', '""""', '   '])('%j has no term to search', async query => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0')
      await store(tx, doc('Alpha'))
      expect(await search(tx, query)).toEqual({
        results: [],
        newestGameVersion: '0.5.0',
      })
    })
  })

  test('English stop words still search Portuguese and other-language rows', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('English', { language: 'en', body: '# English\n\nthe of' }),
        doc('Portugues', { language: 'pt', body: '# Portugues\n\nthe of' }),
      )
      expect(await titles(tx, 'the of')).toEqual(['Portugues'])
    })
  })
})

describe('searchDocs document level', () => {
  test('a word only in the title is found with no heading path', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Zorbax mechanics', {
          body: '# Heading\n\nText.',
          summary: 'Short summary text',
        }),
      )
      const { results } = await search(tx, 'zorbax')
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({
        headingPath: null,
        snippet: 'Short summary text',
      })
    })
  })

  test('a title-only hit without a summary has no snippet', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Zorbax mechanics', { body: '# Heading\n\nText.' }))
      const { results } = await search(tx, 'zorbax')
      expect(results[0]).toMatchObject({ headingPath: null, snippet: null })
    })
  })

  test('a guide link is found by any string in meta, not by numbers or keys', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Route', {
          kind: 'guide_link',
          language: null,
          body: null,
          meta: { class: 'Warrior', tags: ['leveling'], level: 90 },
        }),
      )
      expect(await titles(tx, 'warrior')).toEqual(['Route'])
      expect(await titles(tx, 'leveling')).toEqual(['Route'])
      expect(await titles(tx, '90')).toEqual([])
      expect(await titles(tx, 'class')).toEqual([])
    })
  })

  describe('guide-link assessment', () => {
    function guideLink(title: string, meta: Record<string, unknown>) {
      return doc(title, {
        kind: 'guide_link',
        source: 'guide-links',
        body: null,
        meta: { site: 'guides.example.com', guideType: 'build', ...meta },
      })
    }

    test('S1 a word only in risk or relevance does not match a guide link', async () => {
      await withRollback(db, async tx => {
        await store(tx, guideLink('Route one', { risk: 'high' }))
        expect(await titles(tx, 'high')).toEqual([])
      })
    })

    test('S2 a word only in relevance does not match', async () => {
      await withRollback(db, async tx => {
        await store(tx, guideLink('Route two', { relevance: 'medium' }))
        expect(await titles(tx, 'medium')).toEqual([])
      })
    })

    test('S3 a word only in rank does not match', async () => {
      await withRollback(db, async tx => {
        await store(tx, guideLink('Route three', { rank: 'Tier S' }))
        expect(await titles(tx, 'tier')).toEqual([])
      })
    })

    test('S4 a word only in note finds the link', async () => {
      await withRollback(db, async tx => {
        await store(
          tx,
          guideLink('Route four', {
            note: 'strong zorbax clear speed',
            risk: 'low',
          }),
        )
        expect(await titles(tx, 'zorbax')).toEqual(['Route four'])
      })
    })

    test('S5 the skill finds the link', async () => {
      await withRollback(db, async tx => {
        await store(tx, guideLink('Route five', { skill: 'Spark' }))
        expect(await titles(tx, 'spark')).toEqual(['Route five'])
      })
    })

    test('S6 the ascendancy finds the link', async () => {
      await withRollback(db, async tx => {
        await store(
          tx,
          guideLink('Route six', { ascendancy: 'Gemling Legionnaire' }),
        )
        expect(await titles(tx, 'gemling')).toEqual(['Route six'])
      })
    })

    test('S7 the site is one word: the full host finds the link, its first part does not', async () => {
      await withRollback(db, async tx => {
        await store(tx, guideLink('Route seven', { site: 'maxroll.gg' }))
        expect(await titles(tx, 'maxroll')).toEqual([])
        expect(await titles(tx, 'maxroll.gg')).toEqual(['Route seven'])
      })
    })
  })

  test('a guide link whose meta would overflow a tsvector does not break the search', async () => {
    const distinctWordsOverOneMegabyte = 150_000
    const notes = Array.from(
      { length: distinctWordsOverOneMegabyte },
      (_, i) => `w${i.toString(36)}`,
    )
    await withRollback(db, async tx => {
      await store(tx, doc('Plain note', { body: '# Plain\n\nzorbax' }))
      await store(
        tx,
        doc('Huge route', {
          kind: 'guide_link',
          language: null,
          body: null,
          meta: { notes: `headword ${notes.join(' ')}` },
        }),
      )
      expect(await titles(tx, 'zorbax')).toEqual(['Plain note'])
      expect(await titles(tx, 'headword')).toEqual(['Huge route'])
    })
  })

  test('only the first MAX_META_CHARS characters of meta are searched', async () => {
    const kept =
      'headword '.padEnd(MAX_META_CHARS - ' edgeword'.length, ' f') +
      ' edgeword'
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Long route', {
          kind: 'guide_link',
          language: null,
          body: null,
          meta: { notes: `${kept} tailword` },
        }),
      )
      expect(await titles(tx, 'headword')).toEqual(['Long route'])
      expect(await titles(tx, 'edgeword')).toEqual(['Long route'])
      expect(await titles(tx, 'tailword')).toEqual([])
    })
  })

  test('a guide link with no string in meta is still found by its title', async () => {
    await withRollback(db, async tx => {
      const link = { kind: 'guide_link', body: null } as const
      await store(
        tx,
        doc('Zorbax empty', { ...link, meta: {} }),
        doc('Zorbax numbers', { ...link, meta: { level: 90 } }),
      )
      expect((await titles(tx, 'zorbax')).sort()).toEqual([
        'Zorbax empty',
        'Zorbax numbers',
      ])
    })
  })

  test('a guide link found by its title carries meta and no snippet or heading path', async () => {
    await withRollback(db, async tx => {
      const meta = { site: 'example.com' }
      await store(
        tx,
        doc('Warrior leveling route', {
          kind: 'guide_link',
          body: null,
          url: 'https://example.com/route',
          meta,
        }),
      )
      const { results } = await search(tx, 'warrior')
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({
        snippet: null,
        headingPath: null,
        meta,
        url: 'https://example.com/route',
      })
    })
  })
})

describe('searchDocs ranking', () => {
  test('several matching chunks of one document give one result with the best chunk', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Alpha', {
          body: `# Doc\n\n## First\n\nbreach ${words(20)}\n\n## Second\n\nbreach breach breach\n\n## Third\n\nbreach ${words(20)}`,
        }),
      )
      const { results } = await search(tx, 'breach')
      expect(results).toHaveLength(1)
      expect(results[0]?.headingPath).toBe('Doc > Second')
    })
  })

  test('equal chunk scores give the lowest ordinal', async () => {
    await withRollback(db, async tx => {
      const { doc: stored } = await upsertDoc(tx, doc('Alpha', { body: null }))
      const chunk = (ordinal: number, headingPath: string) => ({
        docId: stored.id,
        ordinal,
        headingPath,
        text: 'breach text',
        language: 'en',
      })
      await tx.insert(docChunks).values(chunk(2, 'Doc > Two'))
      await tx.insert(docChunks).values(chunk(0, 'Doc > Six'))
      const { results } = await search(tx, 'breach')
      expect(results[0]?.headingPath).toBe('Doc > Six')
    })
  })

  test('a short chunk outranks a long one with the same word once', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Long', { body: `# Long\n\nbreach ${words(800)}` }),
        doc('Short', { body: '# Short\n\nbreach is short.' }),
      )
      expect(await titles(tx, 'breach')).toEqual(['Short', 'Long'])
    })
  })

  test('a heading match outranks a text match of the same length', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Alpha', { body: '# Other\n\nbreach beta gamma' }),
        doc('Bravo', { body: '# Breach\n\nalpha beta gamma' }),
      )
      expect(await titles(tx, 'breach')).toEqual(['Bravo', 'Alpha'])
    })
  })

  test('the newest version ranks first, then each older one, then no version', async () => {
    await withRollback(db, async tx => {
      await releases(tx, '0.5.0', '0.5.1', '0.5.2', '0.5.3')
      await store(
        tx,
        doc('Unversioned'),
        doc('V050', { gameVersion: '0.5.0' }),
        doc('V052', { gameVersion: '0.5.2' }),
        doc('V053', { gameVersion: '0.5.3' }),
      )
      const { results } = await search(tx, 'breach')
      expect(results.map(hit => hit.title)).toEqual([
        'V053',
        'V052',
        'V050',
        'Unversioned',
      ])
      expect(results.map(hit => hit.versionsBehind)).toEqual([0, 1, 3, null])
    })
  })

  test('trusted kinds rank above unreviewed, and stale ranks last', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Reviewed', {
          status: 'reviewed',
          publishedAt: new Date('2026-01-01'),
        }),
        doc('Unreviewed', { publishedAt: new Date('2026-04-01') }),
        doc('Stale', { status: 'stale', publishedAt: new Date('2026-05-01') }),
        doc('Patch', {
          kind: 'patch_note',
          publishedAt: new Date('2026-02-01'),
        }),
      )
      expect(await titles(tx, 'breach')).toEqual([
        'Patch',
        'Reviewed',
        'Unreviewed',
        'Stale',
      ])
    })
  })

  test('a document named by the question beats a title-only match, with its best chunk', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('0.5.3 Patch Notes', {
          kind: 'patch_note',
          body: `# Overview\n\npatch ${words(900)}`,
        }),
        doc('Patch Notes Archive', { kind: 'patch_note', body: null }),
      )
      const { results } = await search(tx, '0.5.3 patch notes')
      expect(results.map(hit => hit.title)).toEqual([
        '0.5.3 Patch Notes',
        'Patch Notes Archive',
      ])
      expect(results[0]?.headingPath).toBe('Overview')
    })
  })
})

describe('searchDocs snippet', () => {
  test('a 19,000 character chunk gives a short snippet with no markers', async () => {
    await withRollback(db, async tx => {
      await store(
        tx,
        doc('Alpha', {
          body: `# Alpha\n\n${'The breach opens and monsters spawn around the player. '.repeat(340)}`,
        }),
      )
      const snippet = (await search(tx, 'breach')).results[0]?.snippet ?? ''
      expect(snippet.length).toBeGreaterThan(0)
      expect(snippet.length).toBeLessThanOrEqual(400)
      expect(snippet).not.toContain('<b>')
    })
  })
})

describe('searchDocs ties', () => {
  const dated = (month: number | null, title: string) =>
    doc(title, {
      publishedAt: month === null ? null : new Date(Date.UTC(2026, month - 1)),
    })

  test('equal scores go newest first', async () => {
    await withRollback(db, async tx => {
      await store(tx, dated(1, 'Jan'), dated(3, 'Mar'), dated(2, 'Feb'))
      expect(await titles(tx, 'breach')).toEqual(['Mar', 'Feb', 'Jan'])
    })
  })

  test('a document with no date comes after dated ones', async () => {
    await withRollback(db, async tx => {
      const titleOnly = (month: number | null, title: string) => ({
        ...dated(month, `${title} breach`),
        body: null,
      })
      await store(
        tx,
        titleOnly(null, 'NullA'),
        titleOnly(2, 'Feb'),
        titleOnly(null, 'NullB'),
      )
      const setId = (title: string, id: string) =>
        tx.execute(sql`update docs set id = ${id}::uuid where title = ${title}`)
      await setId('NullA breach', 'ffffffff-ffff-7fff-bfff-ffffffffffff')
      await setId('NullB breach', '00000000-0000-7000-8000-000000000000')
      expect(await titles(tx, 'breach')).toEqual([
        'Feb breach',
        'NullB breach',
        'NullA breach',
      ])
    })
  })

  test('a limit over equal scores returns the same documents every time', async () => {
    await withRollback(db, async tx => {
      await store(tx, dated(1, 'Jan'), dated(3, 'Mar'), dated(2, 'Feb'))
      const first = await titles(tx, 'breach', { limit: 2 })
      expect(first).toEqual(['Mar', 'Feb'])
      expect(await titles(tx, 'breach', { limit: 2 })).toEqual(first)
    })
  })
})

describe('the chunk match', () => {
  test('uses the GIN index', async () => {
    await withRollback(db, async tx => {
      await store(tx, doc('Alpha'), doc('Bravo'), doc('Charlie'))
      await tx.execute(sql`analyze doc_chunks`)
      await tx.execute(sql`set local enable_seqscan = off`)
      await tx.execute(sql`set local enable_indexscan = off`)
      const statement = chunkHits(
        buildQueries(splitQuestion('freezing')),
        sql`true`,
      )
      const { rows } = await tx.execute<{ 'QUERY PLAN': string }>(
        sql`explain ${statement}`,
      )
      const plan = rows.map(row => row['QUERY PLAN']).join('\n')
      expect(plan).toContain('doc_chunks_search_index')
    })
  })
})

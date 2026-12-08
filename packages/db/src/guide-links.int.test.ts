import {
  createLogger,
  GUIDE_LINK_CAPS,
  parseGuideLinkList,
  type GuideLink,
  type GuideLinkList,
} from '@poe2/core'
import { eq, sql } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { Db } from './client.ts'
import { upsertDoc } from './docs.ts'
import { setGameVersion } from './game-versions.ts'
import {
  GUIDE_LINK_SOURCE,
  GuideLinkImportError,
  importGuideLinks,
} from './guide-links.ts'
import { docs } from './schema/docs.ts'
import { gameVersions } from './schema/game-versions.ts'
import { testConfig } from './test-databases.ts'
import { createTestDb, withRollback } from './testing.ts'

vi.setConfig({ testTimeout: 30_000 })

const handle = createTestDb(testConfig())
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const T1 = new Date('2026-12-01T00:00:00Z')
const T2 = new Date('2026-12-02T00:00:00Z')
const T3 = new Date('2026-12-03T00:00:00Z')

async function versions(tx: Db): Promise<void> {
  await setGameVersion(tx, '0.5.5', new Date('2026-09-01T00:00:00Z'), silent)
  await setGameVersion(tx, '1.0.0', new Date('2026-12-11T00:00:00Z'), silent)
}

function link(n: number, extra: Partial<GuideLink> = {}): GuideLink {
  return {
    url: `https://guides.example.com/poe2/build-${String(n)}#top`,
    title: `Build ${String(n)}`,
    guideType: 'build',
    ...extra,
  }
}

const three: GuideLinkList = {
  links: [
    link(1, {
      author: 'Someone',
      class: 'Sorceress',
      ascendancy: 'Stormweaver',
      skill: 'Spark',
      gameVersion: '0.5.5',
      rank: 'Tier S',
      relevance: 'high',
      risk: 'low',
      note: 'Fast clear.',
    }),
    link(2, { risk: 'medium' }),
    link(3),
  ],
}

async function rows(tx: Db) {
  return tx
    .select({
      sourceKey: docs.sourceKey,
      kind: docs.kind,
      url: docs.url,
      title: docs.title,
      author: docs.author,
      language: docs.language,
      gameVersion: gameVersions.version,
      body: docs.body,
      summary: docs.summary,
      meta: docs.meta,
      status: docs.status,
      fetchedAt: docs.fetchedAt,
    })
    .from(docs)
    .leftJoin(gameVersions, eq(gameVersions.id, docs.gameVersionId))
    .where(eq(docs.source, GUIDE_LINK_SOURCE))
    .orderBy(docs.sourceKey)
}

describe('importGuideLinks', () => {
  test('I1 a new list stores guide_link rows with url, site, title, author, class, ascendancy, skill, guide type, version and date added, and no body or summary', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      const result = await importGuideLinks(tx, three, {
        status: 'unreviewed',
        now: T1,
      })
      expect(result).toMatchObject({
        inserted: 3,
        updated: 0,
        unchanged: 0,
        promoted: 0,
      })
      expect(result.links.map(l => l.outcome)).toEqual([
        'inserted',
        'inserted',
        'inserted',
      ])
      const stored = await rows(tx)
      expect(stored[0]).toEqual({
        sourceKey: 'https://guides.example.com/poe2/build-1',
        kind: 'guide_link',
        url: 'https://guides.example.com/poe2/build-1',
        title: 'Build 1',
        author: 'Someone',
        language: 'en',
        gameVersion: '0.5.5',
        body: null,
        summary: null,
        meta: {
          site: 'guides.example.com',
          class: 'Sorceress',
          ascendancy: 'Stormweaver',
          skill: 'Spark',
          guideType: 'build',
          rank: 'Tier S',
          relevance: 'high',
          risk: 'low',
          note: 'Fast clear.',
        },
        status: 'unreviewed',
        fetchedAt: T1,
      })
      expect(stored[2]?.meta).toEqual({
        site: 'guides.example.com',
        guideType: 'build',
      })
      expect(stored[2]?.author).toBeNull()
    })
  })

  test('I2 the same list again is unchanged and keeps its date added', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      const again = await importGuideLinks(tx, three, {
        status: 'unreviewed',
        now: T2,
      })
      expect(again).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 })
      expect((await rows(tx)).map(r => r.fetchedAt)).toEqual([T1, T1, T1])
    })
  })

  test('I3 a changed link is updated and keeps its date added', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      const changed = {
        links: three.links.map((l, i) =>
          i === 1 ? { ...l, risk: 'high' as const } : l,
        ),
      }
      const result = await importGuideLinks(tx, changed, {
        status: 'unreviewed',
        now: T3,
      })
      expect(result).toMatchObject({ updated: 1, unchanged: 2 })
      const stored = await rows(tx)
      expect(stored[1]?.meta).toMatchObject({ risk: 'high' })
      expect(stored[1]?.fetchedAt).toEqual(T1)
    })
  })

  test('I4 a reviewed import stores reviewed rows', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'reviewed', now: T1 })
      expect((await rows(tx)).map(r => r.status)).toEqual([
        'reviewed',
        'reviewed',
        'reviewed',
      ])
    })
  })

  test('I5 an unreviewed change to a reviewed link marks only that link unreviewed', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'reviewed', now: T1 })
      const changed = {
        links: three.links.map((l, i) =>
          i === 0 ? { ...l, note: 'Changed.' } : l,
        ),
      }
      await importGuideLinks(tx, changed, { status: 'unreviewed', now: T2 })
      expect((await rows(tx)).map(r => r.status)).toEqual([
        'unreviewed',
        'reviewed',
        'reviewed',
      ])
    })
  })

  test('I6 a reviewed import promotes unchanged unreviewed links', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      const result = await importGuideLinks(tx, three, {
        status: 'reviewed',
        now: T2,
      })
      expect(result).toMatchObject({ unchanged: 0, promoted: 3 })
      expect(result.links.map(l => l.outcome)).toEqual([
        'promoted',
        'promoted',
        'promoted',
      ])
      const stored = await rows(tx)
      expect(stored.map(r => r.status)).toEqual([
        'reviewed',
        'reviewed',
        'reviewed',
      ])
      expect(stored.map(r => r.fetchedAt)).toEqual([T1, T1, T1])
    })
  })

  test('I7 an unreviewed import of reviewed links with the same content leaves them reviewed', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'reviewed', now: T1 })
      const result = await importGuideLinks(tx, three, {
        status: 'unreviewed',
        now: T2,
      })
      expect(result).toMatchObject({ unchanged: 3, promoted: 0 })
      expect((await rows(tx)).map(r => r.status)).toEqual([
        'reviewed',
        'reviewed',
        'reviewed',
      ])
    })
  })

  test('I8 an unknown version refuses the whole list, naming the link and the version', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      const list = {
        links: [link(1), link(2), link(3, { gameVersion: '0.5.3' })],
      }
      const error = await importGuideLinks(tx, list, {
        status: 'unreviewed',
        now: T1,
      }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(GuideLinkImportError)
      expect((error as Error).message).toContain('links[2]')
      expect((error as Error).message).toContain('0.5.3')
      expect(await rows(tx)).toEqual([])
    })
  })

  test('I9 a version parsed from 1.0 is stored as 1.0.0', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      const parsed = parseGuideLinkList({
        links: [{ ...link(1), gameVersion: '1.0' }],
      })
      if (!parsed.ok) throw new Error('expected the list to parse')
      await importGuideLinks(tx, parsed.list, {
        status: 'unreviewed',
        now: T1,
      })
      expect((await rows(tx))[0]?.gameVersion).toBe('1.0.0')
    })
  })

  test('I10 a link left out of a later list is still stored', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      await importGuideLinks(
        tx,
        { links: three.links.slice(0, 2) },
        { status: 'unreviewed', now: T2 },
      )
      expect(await rows(tx)).toHaveLength(3)
    })
  })

  test('I11 a link with no version has no game version', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(
        tx,
        { links: [link(1)] },
        { status: 'unreviewed', now: T1 },
      )
      expect((await rows(tx))[0]?.gameVersion).toBeNull()
    })
  })

  test('I12 the same link with its fields in another order is unchanged', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      const first = link(1, { risk: 'low', note: 'n', skill: 'Spark' })
      await importGuideLinks(
        tx,
        { links: [first] },
        { status: 'unreviewed', now: T1 },
      )
      const reordered = Object.fromEntries(
        Object.entries(first).reverse(),
      ) as GuideLink
      const result = await importGuideLinks(
        tx,
        { links: [reordered] },
        { status: 'unreviewed', now: T2 },
      )
      expect(result).toMatchObject({ unchanged: 1 })
    })
  })

  test('I13 a reviewed import leaves an unchanged stale link stale', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      await tx
        .update(docs)
        .set({ status: 'stale' })
        .where(eq(docs.source, GUIDE_LINK_SOURCE))
      const result = await importGuideLinks(tx, three, {
        status: 'reviewed',
        now: T2,
      })
      expect(result).toMatchObject({ unchanged: 3, promoted: 0 })
      expect((await rows(tx)).map(r => r.status)).toEqual([
        'stale',
        'stale',
        'stale',
      ])
    })
  })

  test('I15 a link with every field at its cap stores a meta under 2,000 characters', async () => {
    const label = 'h'.repeat(63)
    const host = `${label}.${label}.${label}.${'h'.repeat(61)}`
    const url = `https://${host}/${'p'.repeat(GUIDE_LINK_CAPS.url - host.length - 9)}`
    const parsed = parseGuideLinkList({
      links: [
        {
          url,
          title: 't'.repeat(GUIDE_LINK_CAPS.title),
          guideType: 'league start',
          author: 'a'.repeat(GUIDE_LINK_CAPS.author),
          class: 'c'.repeat(GUIDE_LINK_CAPS.class),
          ascendancy: 'a'.repeat(GUIDE_LINK_CAPS.ascendancy),
          skill: 's'.repeat(GUIDE_LINK_CAPS.skill),
          rank: 'r'.repeat(GUIDE_LINK_CAPS.rank),
          relevance: 'medium',
          risk: 'medium',
          note: 'n'.repeat(GUIDE_LINK_CAPS.note),
        },
      ],
    })
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems))
    await withRollback(db, async tx => {
      await importGuideLinks(tx, parsed.list, { status: 'unreviewed', now: T1 })
      const [row] = await rows(tx)
      expect(Object.keys(row?.meta ?? {})).toHaveLength(9)
      expect(JSON.stringify(row?.meta).length).toBeLessThan(2000)
    })
  })

  test('I16 the stored url is the parsed URL without its fragment', async () => {
    await withRollback(db, async tx => {
      await importGuideLinks(
        tx,
        {
          links: [
            link(1, { url: 'https://Guides.Example.COM./a b?q=x y#top' }),
            link(2, { url: 'https://\u0430pple.example/x' }),
          ],
        },
        { status: 'unreviewed', now: T1 },
      )
      expect((await rows(tx)).map(row => row.url).sort()).toEqual([
        'https://guides.example.com./a%20b?q=x%20y',
        'https://xn--pple-43d.example/x',
      ])
    })
  })

  test('I17 keepReviewed leaves reviewed links as they are and counts them skipped', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'reviewed', now: T1 })
      const before = await rows(tx)
      const result = await importGuideLinks(
        tx,
        {
          links: [
            link(1, { title: 'Changed by the model' }),
            link(2, { risk: 'medium' }),
            link(4),
          ],
        },
        { status: 'unreviewed', now: T2, keepReviewed: true },
      )
      expect(result).toMatchObject({
        inserted: 1,
        updated: 0,
        unchanged: 0,
        skipped: 2,
      })
      expect(result.links.map(({ outcome }) => outcome)).toEqual([
        'skipped',
        'skipped',
        'inserted',
      ])
      const after = await rows(tx)
      expect(after.slice(0, 3)).toEqual(before)
      expect(after[3]).toMatchObject({ status: 'unreviewed', fetchedAt: T2 })
    })
  })

  test('I18 keepReviewed still updates links not yet reviewed, and stale ones', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'unreviewed', now: T1 })
      await tx
        .update(docs)
        .set({ status: 'stale' })
        .where(eq(docs.sourceKey, 'https://guides.example.com/poe2/build-3'))
      const result = await importGuideLinks(
        tx,
        { links: [link(2, { risk: 'high' }), link(3, { title: 'Build 3b' })] },
        { status: 'unreviewed', now: T2, keepReviewed: true },
      )
      expect(result).toMatchObject({ updated: 2, skipped: 0 })
      const after = await rows(tx)
      expect(after[1]).toMatchObject({
        status: 'unreviewed',
        meta: { risk: 'high' },
        fetchedAt: T1,
      })
      expect(after[2]).toMatchObject({
        status: 'unreviewed',
        title: 'Build 3b',
      })
    })
  })

  test('I19 keepReviewed still refuses the whole list when a reviewed link names an unknown version', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      await importGuideLinks(tx, three, { status: 'reviewed', now: T1 })
      const before = await rows(tx)
      const error = await importGuideLinks(
        tx,
        { links: [link(4), link(1, { gameVersion: '0.5.3' })] },
        { status: 'unreviewed', now: T2, keepReviewed: true },
      ).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(GuideLinkImportError)
      expect((error as Error).message).toContain('links[1]')
      expect((error as Error).message).toContain('0.5.3')
      expect(await rows(tx)).toEqual(before)
    })
  })

  test('I14 the import reads and touches only its own source', async () => {
    await withRollback(db, async tx => {
      await versions(tx)
      const key = 'https://guides.example.com/poe2/build-1'
      await upsertDoc(tx, {
        kind: 'note',
        source: 'kb',
        sourceKey: key,
        title: 'A note',
        language: 'en',
        fetchedAt: T1,
        status: 'unreviewed',
        body: '# A note\n\nbreach',
      })
      const result = await importGuideLinks(
        tx,
        { links: [link(1)] },
        { status: 'reviewed', now: T2 },
      )
      expect(result).toMatchObject({ inserted: 1, promoted: 0 })
      const [kb] = await tx
        .select({ status: docs.status, fetchedAt: docs.fetchedAt })
        .from(docs)
        .where(sql`${docs.source} = 'kb' and ${docs.sourceKey} = ${key}`)
      expect(kb).toEqual({ status: 'unreviewed', fetchedAt: T1 })
      expect((await rows(tx))[0]?.fetchedAt).toEqual(T2)
    })
  })
})

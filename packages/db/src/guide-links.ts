import {
  guideLinkKey,
  guideLinkSite,
  type GuideLink,
  type GuideLinkList,
} from '@poe2/core'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './client.ts'
import { DocStoreError, upsertDoc, type DocStatus } from './docs.ts'
import { findGameVersion } from './game-versions.ts'
import { ReferenceDataError } from './reference-error.ts'
import { docs } from './schema/docs.ts'

export const GUIDE_LINK_SOURCE = 'guide-links'

export class GuideLinkImportError extends Error {
  override name = 'GuideLinkImportError'
}

export type GuideLinkOutcome =
  'inserted' | 'updated' | 'unchanged' | 'promoted' | 'skipped'

export type GuideLinkImportResult = {
  inserted: number
  updated: number
  unchanged: number
  promoted: number
  skipped: number
  links: { url: string; outcome: GuideLinkOutcome }[]
}

export type GuideLinkImportOptions = {
  status: Extract<DocStatus, 'unreviewed' | 'reviewed'>
  now?: Date
  /** Leave links already marked reviewed as they are (`skipped`). */
  keepReviewed?: boolean
}

type Stored = { fetchedAt: Date; status: DocStatus }

const META_FIELDS = [
  'class',
  'ascendancy',
  'skill',
  'guideType',
  'rank',
  'relevance',
  'risk',
  'note',
] as const satisfies readonly (keyof GuideLink)[]

function metaOf(link: GuideLink): Record<string, string> {
  const meta: Record<string, string> = { site: guideLinkSite(link.url) }
  for (const field of META_FIELDS) {
    const value = link[field]
    if (value !== undefined) meta[field] = value
  }
  return meta
}

function storedUrl(url: string): string {
  const parsed = new URL(url)
  parsed.hash = ''
  return parsed.href
}

async function storedLinks(
  tx: Db,
  keys: readonly string[],
): Promise<Map<string, Stored>> {
  const rows = await tx
    .select({
      sourceKey: docs.sourceKey,
      fetchedAt: docs.fetchedAt,
      status: docs.status,
    })
    .from(docs)
    .where(
      and(eq(docs.source, GUIDE_LINK_SOURCE), inArray(docs.sourceKey, keys)),
    )
  return new Map(rows.map(({ sourceKey, ...row }) => [sourceKey, row]))
}

async function checkVersion(tx: Db, version: string | undefined) {
  if (version === undefined) return
  try {
    await findGameVersion(tx, version)
  } catch (error) {
    if (!(error instanceof ReferenceDataError)) throw error
    throw new DocStoreError(error.message, { cause: error })
  }
}

async function writeLink(
  tx: Db,
  link: GuideLink,
  key: string,
  before: Stored | undefined,
  { status, now }: { status: GuideLinkImportOptions['status']; now: Date },
): Promise<GuideLinkOutcome> {
  const written = await upsertDoc(tx, {
    kind: 'guide_link',
    source: GUIDE_LINK_SOURCE,
    sourceKey: key,
    title: link.title,
    url: storedUrl(link.url),
    author: link.author ?? null,
    language: 'en',
    gameVersion: link.gameVersion ?? null,
    publishedAt: null,
    fetchedAt: before?.fetchedAt ?? now,
    status,
    meta: metaOf(link),
  })
  if (
    written.outcome !== 'unchanged' ||
    status !== 'reviewed' ||
    written.doc.status !== 'unreviewed'
  ) {
    return written.outcome
  }
  await tx
    .update(docs)
    .set({ status: 'reviewed' })
    .where(eq(docs.id, written.doc.id))
  return 'promoted'
}

/**
 * Stores a parsed guide-link list as `guide_link` docs, in one transaction:
 * every link is written or none is. A link keeps the date it was first
 * added. Nothing is deleted. With `status: 'reviewed'`, an unchanged link
 * still marked unreviewed is promoted; a stale one is left as is. With
 * `keepReviewed`, a link already marked reviewed is not touched.
 */
export async function importGuideLinks(
  db: Db,
  list: GuideLinkList,
  { status, now = new Date(), keepReviewed = false }: GuideLinkImportOptions,
): Promise<GuideLinkImportResult> {
  return db.transaction(async tx => {
    const keys = list.links.map(link => guideLinkKey(link.url))
    const stored = await storedLinks(tx, keys)
    const result: GuideLinkImportResult = {
      inserted: 0,
      updated: 0,
      unchanged: 0,
      promoted: 0,
      skipped: 0,
      links: [],
    }
    for (const [index, link] of list.links.entries()) {
      const key = keys[index] ?? guideLinkKey(link.url)
      const before = stored.get(key)
      let outcome: GuideLinkOutcome = 'skipped'
      try {
        if (keepReviewed && before?.status === 'reviewed') {
          await checkVersion(tx, link.gameVersion)
        } else {
          outcome = await writeLink(tx, link, key, before, { status, now })
        }
      } catch (error) {
        if (!(error instanceof DocStoreError)) throw error
        throw new GuideLinkImportError(
          `links[${String(index)}] (version ${link.gameVersion ?? 'none'}): ${error.message}`,
          { cause: error },
        )
      }
      result[outcome] += 1
      result.links.push({ url: link.url, outcome })
    }
    return result
  })
}

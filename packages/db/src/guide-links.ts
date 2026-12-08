import {
  guideLinkKey,
  guideLinkSite,
  type GuideLink,
  type GuideLinkList,
} from '@poe2/core'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from './client.ts'
import { DocStoreError, upsertDoc, type DocStatus } from './docs.ts'
import { docs } from './schema/docs.ts'

export const GUIDE_LINK_SOURCE = 'guide-links'

export class GuideLinkImportError extends Error {
  override name = 'GuideLinkImportError'
}

export type GuideLinkOutcome = 'inserted' | 'updated' | 'unchanged' | 'promoted'

export type GuideLinkImportResult = {
  inserted: number
  updated: number
  unchanged: number
  promoted: number
  links: { url: string; outcome: GuideLinkOutcome }[]
}

export type GuideLinkImportOptions = {
  status: Extract<DocStatus, 'unreviewed' | 'reviewed'>
  now?: Date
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

function withoutFragment(url: string): string {
  const at = url.indexOf('#')
  return at === -1 ? url : url.slice(0, at)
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

/**
 * Stores a parsed guide-link list as `guide_link` docs, in one transaction:
 * every link is written or none is. A link keeps the date it was first
 * added. Nothing is deleted. With `status: 'reviewed'`, an unchanged link
 * still marked unreviewed is promoted; a stale one is left as is.
 */
export async function importGuideLinks(
  db: Db,
  list: GuideLinkList,
  { status, now = new Date() }: GuideLinkImportOptions,
): Promise<GuideLinkImportResult> {
  return db.transaction(async tx => {
    const keys = list.links.map(link => guideLinkKey(link.url))
    const stored = await storedLinks(tx, keys)
    const result: GuideLinkImportResult = {
      inserted: 0,
      updated: 0,
      unchanged: 0,
      promoted: 0,
      links: [],
    }
    for (const [index, link] of list.links.entries()) {
      const key = keys[index] ?? guideLinkKey(link.url)
      const before = stored.get(key)
      let outcome: GuideLinkOutcome
      try {
        const written = await upsertDoc(tx, {
          kind: 'guide_link',
          source: GUIDE_LINK_SOURCE,
          sourceKey: key,
          title: link.title,
          url: withoutFragment(link.url),
          author: link.author ?? null,
          language: 'en',
          gameVersion: link.gameVersion ?? null,
          publishedAt: null,
          fetchedAt: before?.fetchedAt ?? now,
          status,
          meta: metaOf(link),
        })
        outcome = written.outcome
        if (
          outcome === 'unchanged' &&
          status === 'reviewed' &&
          written.doc.status === 'unreviewed'
        ) {
          await tx
            .update(docs)
            .set({ status: 'reviewed' })
            .where(eq(docs.id, written.doc.id))
          outcome = 'promoted'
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

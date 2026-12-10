import {
  findPastedItems,
  toMessageParts,
  type ParsedItem,
  type PasteLimits,
} from '@poe2/core'
import type { UserPartsResult } from './conversation-service.ts'

/** The part of the user layer intake writes to. */
export type PastedItemsStore = {
  insertMany: (
    conversationId: string,
    items: readonly { originalText: string; parsed: ParsedItem }[],
  ) => Promise<string[]>
}

/**
 * Finds the items in a message, stores each, and answers the parts to store:
 * the user's own words as text, each item as a part that holds its id. A
 * refused paste (too long, too many) stores nothing.
 */
export function createBuildUserParts({
  store,
  limits,
}: {
  store: PastedItemsStore
  limits: PasteLimits
}) {
  return async ({
    conversationId,
    text,
  }: {
    conversationId: string
    text: string
  }): Promise<UserPartsResult> => {
    const found = findPastedItems(text, limits)
    if (!found.ok) return { ok: false, error: found.error.code }
    const items = found.segments.flatMap(segment =>
      segment.type === 'item'
        ? [{ originalText: segment.raw, parsed: segment.item }]
        : [],
    )
    const ids = await store.insertMany(conversationId, items)
    const parts = toMessageParts(found.segments, ids)
    return {
      ok: true,
      parts: parts.length === 0 ? [{ type: 'text', text }] : parts,
    }
  }
}

import { parseItemText, type ParsedItem } from '../item-text/index.ts'
import { findItemBlocks } from './blocks.ts'

export type PasteSegment =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'item'; readonly raw: string; readonly item: ParsedItem }
  | { readonly type: 'unread'; readonly raw: string; readonly reason: string }

export type PasteLimitCode = 'paste-too-long' | 'too-many-items'

export type FindPastedItemsResult =
  | { readonly ok: true; readonly segments: readonly PasteSegment[] }
  | {
      readonly ok: false
      readonly error: {
        readonly code: PasteLimitCode
        readonly message: string
      }
    }

export interface PasteLimits {
  readonly maxItemChars: number
  readonly maxItems: number
}

/**
 * Cuts the items out of a message and parses each. The text segments and the
 * item blocks, in order, add up to the original message.
 */
export function findPastedItems(
  text: string,
  { maxItemChars, maxItems }: PasteLimits,
): FindPastedItemsResult {
  const blocks = findItemBlocks(text)
  if (blocks.length > maxItems) {
    return {
      ok: false,
      error: {
        code: 'too-many-items',
        message: `A message can hold at most ${String(maxItems)} pasted items.`,
      },
    }
  }
  const tooLong = blocks.find(block => block.raw.length > maxItemChars)
  if (tooLong !== undefined) {
    return {
      ok: false,
      error: {
        code: 'paste-too-long',
        message: `A pasted item can be at most ${String(maxItemChars)} characters.`,
      },
    }
  }
  const segments: PasteSegment[] = []
  let at = 0
  const addText = (end: number): void => {
    if (end > at) segments.push({ type: 'text', text: text.slice(at, end) })
  }
  for (const block of blocks) {
    addText(block.start)
    const parsed = parseItemText(block.raw)
    segments.push(
      parsed.ok
        ? { type: 'item', raw: block.raw, item: parsed.item }
        : { type: 'unread', raw: block.raw, reason: parsed.error.message },
    )
    at = block.end
  }
  addText(text.length)
  return { ok: true, segments }
}

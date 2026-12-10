import type { PastedItemPart, UnreadItemPart } from '@poe2/shapes'
import type { PasteSegment } from './find.ts'
import { markerOf } from './summary.ts'

export type MessagePart =
  { type: 'text'; text: string } | PastedItemPart | UnreadItemPart

/**
 * The stored parts of a user message. `ids` are the stored items' ids, one per
 * item segment, in order. The parts in order spell the original message.
 */
export function toMessageParts(
  segments: readonly PasteSegment[],
  ids: readonly string[],
): MessagePart[] {
  const parts: MessagePart[] = []
  let next = 0
  for (const segment of segments) {
    if (segment.type === 'text') {
      parts.push({ type: 'text', text: segment.text })
    } else if (segment.type === 'item') {
      const id = ids[next]
      next += 1
      if (id === undefined) throw new Error('an item segment has no id')
      parts.push({
        type: 'data-pasted-item',
        data: { id, text: segment.raw, summary: markerOf(segment.item) },
      })
    } else {
      parts.push({ type: 'text', text: segment.raw })
      parts.push({ type: 'data-unread-item', data: { reason: segment.reason } })
    }
  }
  return parts
}

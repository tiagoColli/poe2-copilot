import { z } from 'zod'

/** The data of a `data-pasted-item` part: the stored item, by id. */
export const pastedItemDataSchema = z.object({
  id: z.uuid(),
  /** What the user pasted, as written. */
  text: z.string(),
  /** The header and bounded modifier lines the model is shown. */
  summary: z.string(),
})

export type PastedItemData = z.infer<typeof pastedItemDataSchema>

/** The data of a `data-unread-item` part: text that looked like an item but did not parse. */
export const unreadItemDataSchema = z.object({
  reason: z.string(),
})

export type UnreadItemData = z.infer<typeof unreadItemDataSchema>

export type PastedItemPart = {
  type: 'data-pasted-item'
  data: PastedItemData
}

export type UnreadItemPart = {
  type: 'data-unread-item'
  data: UnreadItemData
}

const UNREAD_REASON_MAX = 200

/**
 * What the model reads in place of a data part of a user message, or
 * `undefined` for a part that is not one of ours or is malformed. The raw item
 * text is never in it.
 */
export function modelTextOfPart(part: {
  type: string
  data?: unknown
}): string | undefined {
  if (part.type === 'data-pasted-item') {
    const data = pastedItemDataSchema.safeParse(part.data)
    if (!data.success) return undefined
    return `[Pasted item, id ${data.data.id}: ${data.data.summary}. The full text is stored on the server; do not retype it.]`
  }
  if (part.type === 'data-unread-item') {
    const data = unreadItemDataSchema.safeParse(part.data)
    if (!data.success) return undefined
    return `[The text above looks like a pasted item but could not be read (${data.data.reason.slice(0, UNREAD_REASON_MAX)}); it is passed as written.]`
  }
  return undefined
}

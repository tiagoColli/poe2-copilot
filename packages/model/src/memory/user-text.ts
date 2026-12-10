import type { UserTexts } from './prompts.ts'

/** The characters of the user's own words one review reads. */
export const USER_TEXT_MAX_CHARS = 12_000

type Part = { readonly type: string; readonly [key: string]: unknown }
export type PathMessage = {
  id: string
  role: string
  parts: readonly Part[]
}

const SEPARATOR = '\n---\n'

/**
 * What one user message says: its text parts. A pasted item is not read: its
 * lines come from a site or a chat, not from the user, and the review needs
 * prose, not item data.
 */
function textOf(message: PathMessage): string {
  const pieces: string[] = []
  for (const part of message.parts) {
    if (part.type === 'text' && typeof part['text'] === 'string') {
      pieces.push(part['text'])
    }
  }
  return pieces.join('\n').trim()
}

/**
 * The text the user wrote on the current path, split into what is new since
 * the previous review (`freshIds`; undefined means everything is new) and what
 * was already reviewed. Assistant, tool, reasoning, source, file and pasted item parts never
 * appear. Together at most `USER_TEXT_MAX_CHARS`: the newest messages are kept,
 * cut at a message boundary.
 */
export function userTextOf(
  messages: readonly PathMessage[],
  freshIds?: ReadonlySet<string>,
  maxChars: number = USER_TEXT_MAX_CHARS,
): UserTexts {
  const own = messages
    .filter(message => message.role === 'user')
    .map(message => ({
      fresh: freshIds === undefined || freshIds.has(message.id),
      text: textOf(message),
    }))
    .filter(message => message.text !== '')
  const kept: typeof own = []
  let used = 0
  for (const message of own.reverse()) {
    const cost = message.text.length + SEPARATOR.length
    if (used + cost > maxChars) {
      if (kept.length === 0) {
        kept.push({ ...message, text: message.text.slice(-maxChars) })
      }
      break
    }
    kept.push(message)
    used += cost
  }
  kept.reverse()
  const join = (fresh: boolean) =>
    kept
      .filter(message => message.fresh === fresh)
      .map(message => message.text)
      .join(SEPARATOR)
  return { fresh: join(true), earlier: join(false) }
}

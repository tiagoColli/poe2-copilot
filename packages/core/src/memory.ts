import { z } from 'zod'

/** The longest a saved memory may be, after normalising. */
export const MEMORY_TEXT_MAX_CHARS = 200

/** How many memories one user may keep unless `MEMORY_MAX_ENTRIES` says otherwise. */
export const DEFAULT_MEMORY_MAX_ENTRIES = 20

/** One line: edges trimmed, every run of whitespace (newlines included) one space. */
export function normalizeMemoryText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const INVISIBLE = /[\p{Cc}\p{Cf}\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u
const LINK = /https?:\/\/|www\.|\]\(/i

/**
 * The format rules for a memory: one line of up to 200 characters with no
 * control or invisible character and no link. What is worth remembering is
 * not decided here; the tool description and the review pass say that.
 */
export const memoryTextSchema = z
  .string()
  .transform(normalizeMemoryText)
  .pipe(
    z
      .string()
      .min(1, 'the memory is empty')
      .max(MEMORY_TEXT_MAX_CHARS, 'the memory is too long')
      .refine(
        text => !INVISIBLE.test(text),
        'the memory has a hidden character',
      )
      .refine(text => !LINK.test(text), 'the memory has a link'),
  )

/** What replaces a deleted memory's text in the copies kept elsewhere. */
export const DELETED_MEMORY_TEXT = '[deleted]'

const NOTED_LINE = /^- (added|changed|removed): /

/**
 * The text of a stored session block with one memory's text blanked: its line
 * under the memories (with or without a league tag) and its quoted form in the
 * noted lines. Another memory that only shares a substring is left alone.
 */
export function blankMemoryInBlock(
  blockText: string,
  memoryText: string,
): string {
  const quoted = `"${memoryText}"`
  return blockText
    .split('\n')
    .map(line => {
      if (line === `- ${memoryText}`) return `- ${DELETED_MEMORY_TEXT}`
      const tagged = `- ${memoryText} (league: `
      if (line.startsWith(tagged) && line.endsWith(')')) {
        return `- ${DELETED_MEMORY_TEXT}${line.slice(tagged.length - ' (league: '.length)}`
      }
      if (NOTED_LINE.test(line) && line.includes(quoted)) {
        return line.split(quoted).join(`"${DELETED_MEMORY_TEXT}"`)
      }
      return line
    })
    .join('\n')
}

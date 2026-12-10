import { z } from 'zod'

/** The heading of what a chat's background says was noted since the last chat. Data only. */
export const NOTED_HEADING = 'Noted after your last chat:'

/** The most change lines shown; the rest are one "and N more" line. */
export const NOTED_MAX_LINES = 10

/** One change the automatic memory pass made. */
export const memoryChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), text: z.string() }),
  z.object({
    action: z.literal('update'),
    text: z.string(),
    previousText: z.string(),
  }),
  z.object({ action: z.literal('remove'), text: z.string() }),
])

export type MemoryChange = z.infer<typeof memoryChangeSchema>

function lineOf(change: MemoryChange): string {
  switch (change.action) {
    case 'add':
      return `- added: "${change.text}"`
    case 'update':
      return `- changed: "${change.previousText}" to "${change.text}"`
    case 'remove':
      return `- removed: "${change.text}"`
  }
}

/** The lines for the background block: one per change, cut to 10 plus "and N more". Nothing to say gives undefined. */
export function renderNoted(
  changes: readonly MemoryChange[],
): { heading: string; lines: string[] } | undefined {
  if (changes.length === 0) return undefined
  const lines = changes.slice(0, NOTED_MAX_LINES).map(lineOf)
  if (changes.length > NOTED_MAX_LINES) {
    lines.push(`- and ${String(changes.length - NOTED_MAX_LINES)} more`)
  }
  return { heading: NOTED_HEADING, lines }
}

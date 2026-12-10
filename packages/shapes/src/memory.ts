import { z } from 'zod'

/** One saved memory as the Memory routes answer it. */
export const memoryEntrySchema = z.object({
  id: z.uuid(),
  text: z.string(),
  /** The league the entry is tied to, or null for a general entry. */
  league: z.string().nullable(),
  /** The tied league is over; the entry is kept but no longer loaded into chats. */
  leagueEnded: z.boolean(),
  createdAt: z.iso.datetime(),
})

export type MemoryEntry = z.infer<typeof memoryEntrySchema>

/** What `memory_save` returns. */
export const memorySaveOutput = z.object({
  id: z.uuid(),
  text: z.string(),
  league: z.string().nullable(),
  /** The same text was already saved: nothing new was stored and no slot was used. */
  alreadySaved: z.boolean(),
})

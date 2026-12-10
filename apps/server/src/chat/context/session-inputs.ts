import { leagueDay, renderNoted, type MemoryChange } from '@poe2/core'
import type { SessionInputs } from './session-context.ts'

export type SessionPorts = {
  now: () => Date
  /** The league that is current at `now`; a failing lookup throws. */
  currentLeague: (now: Date) => Promise<
    | {
        name: string
        startsAt: Date | null
        startsAtEstimated: boolean
        gameVersion: string | null
      }
    | undefined
  >
  memories: {
    listLoadable: (
      now: Date,
    ) => Promise<{ text: string; league: string | null }[]>
  }
  summaries: {
    latestExcept: (
      conversationId: string,
    ) => Promise<{ summary: string; coveredUntil: string } | undefined>
  }
  reviews: {
    untoldChanges: () => Promise<{
      reviewIds: string[]
      changes: MemoryChange[]
    }>
    markTold: (reviewIds: readonly string[]) => Promise<number>
  }
}

/** The time a database timestamp text such as `2026-12-08 10:00:00.000001+00` stands for. */
function dateOf(timestamp: string): Date {
  const iso = timestamp
    .replace(' ', 'T')
    .replace(/([+-]\d{2})$/, '$1:00')
    .replace(/(\.\d{3})\d+/, '$1')
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`"${timestamp}" is not a timestamp`)
  }
  return date
}

/** Reads what the block is built from. A failing read is the caller's to handle. */
export async function gatherSessionInputs(
  ports: SessionPorts,
  conversationId: string,
): Promise<{ inputs: SessionInputs; reviewIds: string[] }> {
  const now = ports.now()
  const [league, memories, summary, untold] = await Promise.all([
    ports.currentLeague(now),
    ports.memories.listLoadable(now),
    ports.summaries.latestExcept(conversationId),
    ports.reviews.untoldChanges(),
  ])
  return {
    inputs: {
      now,
      league:
        league === undefined
          ? null
          : {
              name: league.name,
              day: leagueDay(league.startsAt, now),
              startsAtEstimated: league.startsAtEstimated,
              gameVersion: league.gameVersion,
            },
      character: null,
      memories: memories.map(({ text, league }) => ({ text, league })),
      noted: renderNoted(untold.changes)?.lines ?? [],
      summary:
        summary === undefined
          ? null
          : { text: summary.summary, on: dateOf(summary.coveredUntil) },
    },
    reviewIds: untold.reviewIds,
  }
}

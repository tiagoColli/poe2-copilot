import { leagueDay } from '@poe2/core'
import { findLeagueState, type Db, type LeagueState } from '@poe2/db'
import {
  LEAGUE_ORIGIN_SOURCE,
  leagueStateOutput,
  type Origin,
} from '@poe2/shapes'
import { z } from 'zod'
import { defineTool, requireDb, ToolError } from './define.ts'

const input = z.object({ league: z.string().min(1).max(200).optional() })

export type LeagueStateInput = z.output<typeof input>

export type LeagueStateOutput = {
  league: string
  realm: string
  active: boolean
  day: number | null
  startsAt: string | null
  startsAtEstimated: boolean | null
  gameVersion: string | null
  origins: Origin[]
}

/**
 * The league row is the origin, as far as it proves: a league source listed
 * the league at `importedAt`. The start date is our own first-seen time or a
 * manual value and the game version our own link, so neither is claimed.
 */
export function leagueOrigin(state: LeagueState): Origin | undefined {
  if (state.importedAt === null) return undefined
  return {
    source: LEAGUE_ORIGIN_SOURCE,
    importedAt: state.importedAt.toISOString(),
    league: state.name,
    ...((state.startsAt === null || state.startsAtEstimated) && {
      status: 'unreviewed' as const,
    }),
  }
}

export async function leagueStateOf(
  db: Db,
  { league }: LeagueStateInput,
  now: Date,
): Promise<LeagueStateOutput> {
  const state = await findLeagueState(
    db,
    league === undefined ? { now } : { name: league },
  )
  if (state === undefined) {
    throw new ToolError(
      league === undefined
        ? 'No current league: no active softcore league has started'
        : `Unknown league: ${league}`,
    )
  }
  const origin = leagueOrigin(state)
  return {
    league: state.name,
    realm: state.realm,
    active: state.active,
    day: leagueDay(state.startsAt, now),
    startsAt: state.startsAt?.toISOString() ?? null,
    startsAtEstimated: state.startsAt === null ? null : state.startsAtEstimated,
    gameVersion: state.gameVersion,
    origins: origin === undefined ? [] : [origin],
  }
}

export const leagueState = defineTool({
  name: 'league_state',
  description:
    'The current PoE2 league (the active softcore league that started last; one set to start later does not count), or the named one: its league day (day 1 = the start), start date, whether that date is estimated, and the game version it runs on.',
  input,
  output: leagueStateOutput,
  handler: (args, ctx) => leagueStateOf(requireDb(ctx), args, new Date()),
})

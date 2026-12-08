import { setLeagueStart } from '@poe2/db'
import { z } from 'zod'
import { defineJob } from '../define.ts'
import { digestKey } from '../run-key.ts'
import { manualDate, toInstant } from './date.ts'

export const SET_LEAGUE_START_JOB = 'set-league-start'

export const setLeagueStartJob = defineJob({
  name: SET_LEAGUE_START_JOB,
  description: 'Confirms the start date of a league.',
  data: z.object({
    league: z.string().trim().min(1).max(100),
    startsAt: manualDate,
  }),
  source: 'manual',
  dataset: 'league-start',
  retry: { retryLimit: 0 },
  runKey: ({ league, startsAt }) =>
    digestKey([league, toInstant(startsAt).toISOString()]),
  async handler({ league, startsAt }, ctx) {
    const result = await setLeagueStart(ctx.db, {
      name: league,
      startsAt: toInstant(startsAt),
    })
    ctx.run.setLabel(result.league.name)
    ctx.run.count({ upserted: 1 })
    await ctx.run.event('info', 'set', 'league start set', {
      gameVersion: result.gameVersion,
    })
    return { gameVersion: result.gameVersion }
  },
})

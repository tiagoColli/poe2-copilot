import { setGameVersion } from '@poe2/db'
import { z } from 'zod'
import { defineJob } from '../define.ts'
import { digestKey } from '../run-key.ts'
import { manualDate, toInstant } from './date.ts'

export const SET_GAME_VERSION_JOB = 'set-game-version'

export const setGameVersionJob = defineJob({
  name: SET_GAME_VERSION_JOB,
  description: 'Confirms the release date of a game version.',
  data: z.object({
    label: z.string().trim().min(1).max(100),
    releasedAt: manualDate,
  }),
  source: 'manual',
  dataset: 'game-version',
  retry: { retryLimit: 0 },
  runKey: ({ label, releasedAt }) =>
    digestKey([label, toInstant(releasedAt).toISOString()]),
  async handler({ label, releasedAt }, ctx) {
    const result = await setGameVersion(
      ctx.db,
      label,
      toInstant(releasedAt),
      ctx.logger,
    )
    ctx.run.setLabel(result.gameVersion.version)
    ctx.run.count(
      result.outcome === 'unchanged' ? { skipped: 1 } : { upserted: 1 },
    )
    await ctx.run.event('info', 'set', 'game version set', {
      outcome: result.outcome,
      neighboursMoved: result.neighboursMoved.length,
    })
    return { outcome: result.outcome }
  },
})

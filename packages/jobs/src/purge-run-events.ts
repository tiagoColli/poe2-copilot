import { EVENT_RETENTION_DAYS, purgeRunEvents } from '@poe2/db'
import { z } from 'zod'
import { defineJob } from './define.ts'

const DAY_MS = 24 * 60 * 60 * 1000

export const purgeRunEventsJob = defineJob({
  name: 'purge-run-events',
  description: `Deletes run events older than ${String(EVENT_RETENTION_DAYS)} days. Runs are kept.`,
  data: z.object({}),
  cron: '30 3 * * *',
  runLog: false,
  handler: async (_data, { db, logger }) => {
    const before = new Date(Date.now() - EVENT_RETENTION_DAYS * DAY_MS)
    const deleted = await purgeRunEvents(db, before)
    logger.info({ deleted, before }, 'run events purged')
    return { deleted }
  },
})

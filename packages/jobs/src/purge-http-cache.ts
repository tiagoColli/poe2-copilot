import { purgeExpiredHttpCache } from '@poe2/db'
import { z } from 'zod'
import { defineJob } from './define.ts'

export const purgeHttpCacheJob = defineJob({
  name: 'purge-http-cache',
  description:
    'Deletes expired response-cache rows (http_cache) that no later read removed.',
  data: z.object({}),
  cron: '45 3 * * *',
  handler: async (_data, { db, logger, run }) => {
    const deleted = await purgeExpiredHttpCache(db)
    run.count({ deleted })
    logger.info({ deleted }, 'http cache purged')
    return { deleted }
  },
})

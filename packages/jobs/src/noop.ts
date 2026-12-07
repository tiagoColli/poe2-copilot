import { z } from 'zod'
import { defineJob } from './define.ts'

export const noop = defineJob({
  name: 'noop',
  description:
    'Does nothing. Proves the job runner and the run log end to end.',
  data: z.object({}),
  cron: '0 * * * *',
  handler: async (_data, { run }) => {
    run.count({ skipped: 0 })
    await run.event('info', 'noop', 'nothing to do')
    return { ok: true }
  },
})

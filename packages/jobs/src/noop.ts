import { z } from 'zod'
import { defineJob } from './define.ts'

export const noop = defineJob({
  name: 'noop',
  description: 'Does nothing. Proves the job runner end to end.',
  data: z.object({}),
  cron: '0 * * * *',
  handler: () => ({ ok: true }),
})

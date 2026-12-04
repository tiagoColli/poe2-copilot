import type { PgBoss, SendOptions } from 'pg-boss'
import type { z } from 'zod'
import type { Job } from './define.ts'

export async function sendJob<S extends z.ZodObject>(
  boss: PgBoss,
  job: Job<S>,
  data: z.input<S>,
  options?: SendOptions,
): Promise<string | null> {
  job.data.parse(data)
  return boss.send(job.name, data, options)
}

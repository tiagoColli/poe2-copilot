import type { PgBoss, SendOptions } from 'pg-boss'
import type { z } from 'zod'
import type { Job, JobSender, JobSendOptions } from './define.ts'
import { RUN_META_KEY } from './run-meta.ts'

export async function sendJob<S extends z.ZodObject>(
  boss: PgBoss,
  job: Job<S>,
  data: z.input<S>,
  options?: SendOptions,
): Promise<string | null> {
  job.data.parse(data)
  return boss.send(job.name, data, options)
}

/** The sender a handler gets: `sendJob` on the runner's queue, with `run` as the job's `_run`. */
export function createJobSender(boss: PgBoss): JobSender {
  return (job, data, { run, ...options }: JobSendOptions = {}) =>
    sendJob(
      boss,
      job,
      run === undefined ? data : { ...data, [RUN_META_KEY]: run },
      options,
    )
}

export const refuseSend: JobSender = () =>
  Promise.reject(new Error('this process has no job queue'))

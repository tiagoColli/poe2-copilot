import type { Job } from './define.ts'
import { RUN_META_KEY } from './run-meta.ts'

const JOB_NAME = /^[a-z][a-z0-9-]{0,62}$/

export type JobList = {
  list: () => readonly Job[]
  get: (name: string) => Job | undefined
}

function check(job: Job): void {
  if (!JOB_NAME.test(job.name)) {
    throw new Error(`invalid job name: ${job.name}`)
  }
  if (job.cron !== undefined && !job.data.safeParse({}).success) {
    throw new Error(
      `job "${job.name}" has a cron but its data schema rejects {}`,
    )
  }
  if (Object.hasOwn(job.data.shape, RUN_META_KEY)) {
    throw new Error(
      `job "${job.name}" data must not use the reserved key ${RUN_META_KEY}`,
    )
  }
  if (
    job.runLog === false &&
    (job.source !== undefined || job.dataset !== undefined)
  ) {
    throw new Error(
      `job "${job.name}" has runLog false, so it cannot set a source or dataset`,
    )
  }
}

export function createJobList(jobs: readonly Job[]): JobList {
  const byName = new Map<string, Job>()
  for (const job of jobs) {
    if (byName.has(job.name)) {
      throw new Error(`duplicate job name: ${job.name}`)
    }
    check(job)
    byName.set(job.name, job)
  }
  const list = Object.freeze([...byName.values()])
  return { list: () => list, get: name => byName.get(name) }
}

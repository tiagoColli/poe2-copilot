import { z } from 'zod'
import type { Job } from './define.ts'
import { RUN_META_KEY } from './run-meta.ts'

const JOB_NAME = /^[a-z][a-z0-9-]{0,62}$/

export type JobInfo = {
  name: string
  description: string
  cron: string | null
  source: string | null
  dataset: string | null
  chat: boolean
  onDemand: boolean
  params: Record<string, unknown>
}

export type JobList = {
  list: () => readonly Job[]
  get: (name: string) => Job | undefined
  info: () => readonly JobInfo[]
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
  if (job.runLog === false && job.chat === true) {
    throw new Error(
      `job "${job.name}" has runLog false, so it cannot be a chat job`,
    )
  }
}

function paramsSchema(job: Job): Record<string, unknown> {
  try {
    return z.toJSONSchema(job.data, { io: 'input' })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `job "${job.name}" params cannot be shown as JSON Schema: ${reason}`,
      { cause: error },
    )
  }
}

function infoOf(job: Job): JobInfo {
  return {
    name: job.name,
    description: job.description,
    cron: job.cron ?? null,
    source: job.source ?? null,
    dataset: job.dataset ?? null,
    chat: job.chat === true,
    onDemand: job.runLog !== false,
    params: paramsSchema(job),
  }
}

export function createJobList(jobs: readonly Job[]): JobList {
  const byName = new Map<string, Job>()
  const infos: JobInfo[] = []
  for (const job of jobs) {
    if (byName.has(job.name)) {
      throw new Error(`duplicate job name: ${job.name}`)
    }
    check(job)
    infos.push(infoOf(job))
    byName.set(job.name, job)
  }
  const list = Object.freeze([...byName.values()])
  const info = Object.freeze(infos)
  return { list: () => list, get: name => byName.get(name), info: () => info }
}

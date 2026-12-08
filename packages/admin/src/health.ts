import type { RegisteredSchedule, RunHealth, RunView } from '@poe2/db'
import type { JobInfo } from '@poe2/jobs'
import type { NextRun, SchedulePreview } from './schedule-preview.ts'

export type HealthRow = {
  job: string
  source: string | null
  dataset: string | null
  /** The name is in the job list. */
  known: boolean
  description: string | null
  /** The cron in code for a known job, else the cron of a stray schedule. */
  cron: string | null
  /** A schedule is registered for the name. */
  scheduled: boolean
  nextRun: Date | null
  scheduleError: string | null
  lastRun: RunView | null
  lastSuccess: RunView | null
  failuresInRow: number
  /** The source version of the last success. */
  versionLabel: string | null
}

export type HealthInput = {
  jobs: readonly Pick<
    JobInfo,
    'name' | 'description' | 'cron' | 'source' | 'dataset'
  >[]
  runs: readonly RunHealth[]
  schedules: readonly Pick<
    RegisteredSchedule,
    'name' | 'key' | 'cron' | 'timezone'
  >[]
  now: Date
  nextRun: SchedulePreview
}

function order(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  return a < b ? -1 : 1
}

/** One row per job and source: the run log, the job list and the registered schedules merged. */
export function buildHealth({
  jobs,
  runs,
  schedules,
  now,
  nextRun,
}: HealthInput): HealthRow[] {
  const known = new Map(jobs.map(job => [job.name, job]))
  const scheduleOf = new Map(
    schedules.filter(row => row.key === '').map(row => [row.name, row]),
  )
  const previews = new Map<string, NextRun>()
  function preview(name: string): NextRun {
    const schedule = scheduleOf.get(name)
    if (schedule === undefined) return { nextRun: null, scheduleError: null }
    let found = previews.get(name)
    if (found === undefined) {
      found = nextRun(schedule, now)
      previews.set(name, found)
    }
    return found
  }

  function row(
    job: string,
    source: string | null,
    dataset: string | null,
    run: Pick<RunHealth, 'lastRun' | 'lastSuccess' | 'failuresInRow'> | null,
  ): HealthRow {
    const listed = known.get(job)
    const schedule = scheduleOf.get(job)
    return {
      job,
      source,
      dataset,
      known: listed !== undefined,
      description: listed?.description ?? null,
      cron: listed === undefined ? (schedule?.cron ?? null) : listed.cron,
      scheduled: schedule !== undefined,
      ...preview(job),
      lastRun: run?.lastRun ?? null,
      lastSuccess: run?.lastSuccess ?? null,
      failuresInRow: run?.failuresInRow ?? 0,
      versionLabel: run?.lastSuccess?.sourceVersion ?? null,
    }
  }

  const rows = runs.map(run => row(run.job, run.source, run.dataset, run))
  const withRuns = new Set(runs.map(run => run.job))
  for (const job of jobs) {
    if (!withRuns.has(job.name)) {
      rows.push(row(job.name, job.source, job.dataset, null))
    }
  }
  for (const name of scheduleOf.keys()) {
    if (!known.has(name) && !withRuns.has(name)) {
      rows.push(row(name, null, null, null))
    }
  }
  return rows.sort(
    (a, b) =>
      order(a.job, b.job) ||
      order(a.source, b.source) ||
      order(a.dataset, b.dataset),
  )
}

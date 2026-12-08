import {
  PATCH_NOTES_PASTE_JOB,
  SET_GAME_VERSION_JOB,
  SET_LEAGUE_START_JOB,
  type JobList,
} from '@poe2/jobs'
import { z } from 'zod'

/** The patch-note form's request: what `pnpm patch-note:add` takes, with the file's text in `body`. */
export const patchNoteRequest = z.object({
  url: z.string(),
  title: z.string(),
  date: z.string(),
  format: z.enum(['html', 'markdown']),
  body: z.string(),
  replace: z.boolean().default(false),
})

export type PatchNoteRequest = z.output<typeof patchNoteRequest>

export type FormEntry = {
  id: string
  title: string
  job: string
  route: string
  /** JSON Schema of what the form posts. */
  input: Record<string, unknown>
}

export type FormRegistry = {
  list: () => readonly FormEntry[]
  get: (id: string) => FormEntry | undefined
  byJob: (job: string) => FormEntry | undefined
}

export function createFormRegistry(
  entries: readonly FormEntry[],
  jobs: JobList,
): FormRegistry {
  const byId = new Map<string, FormEntry>()
  const byJob = new Map<string, FormEntry>()
  for (const entry of entries) {
    if (byId.has(entry.id)) throw new Error(`duplicate form id: ${entry.id}`)
    if (jobs.get(entry.job) === undefined) {
      throw new Error(
        `form ${entry.id} is on a job that is not listed: ${entry.job}`,
      )
    }
    const other = byJob.get(entry.job)
    if (other !== undefined) {
      throw new Error(
        `forms ${other.id} and ${entry.id} are both on job ${entry.job}`,
      )
    }
    byId.set(entry.id, entry)
    byJob.set(entry.job, entry)
  }
  return {
    list: () => entries,
    get: id => byId.get(id),
    byJob: job => byJob.get(job),
  }
}

function paramsOf(jobs: JobList, name: string): Record<string, unknown> {
  const info = jobs.info().find(job => job.name === name)
  if (info === undefined) throw new Error(`job ${name} is not listed`)
  return info.params
}

/** The forms of the shipped jobs. Other tickets add theirs here. */
export function shippedForms(jobs: JobList): FormRegistry {
  return createFormRegistry(
    [
      {
        id: 'patch-note',
        title: 'Add a patch note',
        job: PATCH_NOTES_PASTE_JOB,
        route: 'POST /api/admin/forms/patch-note',
        input: z.toJSONSchema(patchNoteRequest, { io: 'input' }),
      },
      {
        id: 'league-start',
        title: 'Set a league start',
        job: SET_LEAGUE_START_JOB,
        route: `POST /api/admin/jobs/${SET_LEAGUE_START_JOB}/start`,
        input: paramsOf(jobs, SET_LEAGUE_START_JOB),
      },
      {
        id: 'game-version',
        title: 'Set a game version release date',
        job: SET_GAME_VERSION_JOB,
        route: `POST /api/admin/jobs/${SET_GAME_VERSION_JOB}/start`,
        input: paramsOf(jobs, SET_GAME_VERSION_JOB),
      },
    ],
    jobs,
  )
}

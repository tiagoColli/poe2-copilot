import type { RawStore } from '@poe2/core'
import {
  rawStoreUsage,
  registeredSchedules,
  runHealth,
  runsBetween,
  schedulerState,
  type Db,
  type RunsBetweenOptions,
  type RunView,
} from '@poe2/db'
import {
  checkPasteInput,
  PATCH_NOTES_PASTE_JOB,
  pasteJobData,
  PasteInputError,
  refusePasteOverFeed,
  storePasteBody,
  type JobControl,
  type JobInfo,
  type JobList,
  type RunStatusView,
  type StartResult,
} from '@poe2/jobs'
import type { FormEntry, FormRegistry, PatchNoteRequest } from './forms.ts'
import { buildHealth, type HealthRow } from './health.ts'
import type { AdminRefusal } from './refusals.ts'
import type { SchedulePreview } from './schedule-preview.ts'

export type AdminHealth = {
  now: Date
  database: string
  scheduler: { alive: boolean; lastHeartbeat: Date | null }
  rawStore: {
    root: string
    files: number
    bytes: number
    alarmBytes: number
    over: boolean
  }
  jobs: HealthRow[]
}

export type AdminJob = JobInfo & { form: string | null }

export type AdminStart = (StartResult & { rawHash?: string }) | AdminRefusal

export type AdminService = {
  health(): Promise<AdminHealth>
  runs(options: RunsBetweenOptions): Promise<RunView[]>
  run(id: string): Promise<RunStatusView | undefined>
  jobs(): AdminJob[]
  start(name: string, params: unknown): Promise<StartResult | AdminRefusal>
  forms(): readonly FormEntry[]
  addPatchNote(request: PatchNoteRequest): Promise<AdminStart>
}

export type AdminServiceOptions = {
  db: Db
  control: JobControl
  jobs: JobList
  forms: FormRegistry
  rawStore: RawStore
  /** The raw store folder, as resolved. */
  rawRoot: string
  /** `host:port/name`, with no user or password. */
  database: string
  bossSchema: string
  /** Who started the work, for the run log. */
  by: string | null
  now?: () => Date
  nextRun: SchedulePreview
}

const EVENT_LIMIT = 500

export function createAdminService({
  db,
  control,
  jobs,
  forms,
  rawStore,
  rawRoot,
  database,
  bossSchema,
  by,
  now = () => new Date(),
  nextRun,
}: AdminServiceOptions): AdminService {
  return {
    async health() {
      const at = now()
      const [runs, schedules, scheduler, usage] = await Promise.all([
        runHealth(db, { now: at }),
        registeredSchedules(db, { bossSchema }),
        schedulerState(db, { bossSchema, now: at }),
        rawStoreUsage(db),
      ])
      return {
        now: at,
        database,
        scheduler,
        rawStore: { root: rawRoot, ...usage },
        jobs: buildHealth({
          jobs: jobs.info(),
          runs,
          schedules,
          now: at,
          nextRun,
        }),
      }
    },

    runs: options => runsBetween(db, options),

    run: id => control.status(id, { eventLimit: EVENT_LIMIT }),

    jobs: () =>
      control
        .list()
        .map(job => ({ ...job, form: forms.byJob(job.name)?.id ?? null })),

    forms: () => forms.list(),

    async start(name, params) {
      if (name === PATCH_NOTES_PASTE_JOB) {
        return {
          refused: 'form_only',
          message: 'use POST /api/admin/forms/patch-note',
        }
      }
      return control.start(name, params, by)
    },

    async addPatchNote(request) {
      const checked = checkPasteInput(
        { ...request, body: Buffer.from(request.body, 'utf8') },
        now(),
      )
      if ('issues' in checked) throw new PasteInputError(checked.issues)
      if (!request.replace) await refusePasteOverFeed(db, checked.threadId)
      const rawHash = await storePasteBody(rawStore, checked)
      const started = await control.start(
        PATCH_NOTES_PASTE_JOB,
        pasteJobData(checked, rawHash),
        by,
      )
      return 'refused' in started ? started : { ...started, rawHash }
    },
  }
}

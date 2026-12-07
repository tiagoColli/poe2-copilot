import { RUN_TRIGGERS, type RunTrigger } from '@poe2/db'
import { z } from 'zod'

/** The key of job data that says who started a run. The runner removes it before parsing. */
export const RUN_META_KEY = '_run'

export const MAX_STARTED_BY_LENGTH = 200

export type RunMeta = { trigger: RunTrigger; by: string | null }

export type RunMetaRead = {
  meta: RunMeta
  /** The job data without `_run`. */
  rest: unknown
  /** Set when `_run` is present but not valid: the raw value, for the run's event. */
  problem?: { value: unknown }
}

const runMetaSchema = z.object({
  trigger: z.enum(RUN_TRIGGERS),
  by: z.string().max(MAX_STARTED_BY_LENGTH).optional(),
})

/** The `_run` data of a job a person starts from the command line. */
export function cliRunMeta(user: string | undefined) {
  const by = user?.slice(0, MAX_STARTED_BY_LENGTH)
  return by ? { trigger: 'cli', by } : { trigger: 'cli' }
}

const CRON: RunMeta = { trigger: 'cron', by: null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readRunMeta(raw: unknown): RunMetaRead {
  if (raw === null || raw === undefined) return { meta: CRON, rest: {} }
  if (!isRecord(raw) || !Object.hasOwn(raw, RUN_META_KEY)) {
    return { meta: CRON, rest: raw }
  }
  const { [RUN_META_KEY]: value, ...rest } = raw
  const parsed = runMetaSchema.safeParse(value)
  if (!parsed.success) return { meta: CRON, rest, problem: { value } }
  return {
    meta: { trigger: parsed.data.trigger, by: parsed.data.by ?? null },
    rest,
  }
}

export class InvalidRunMeta extends Error {
  override name = 'InvalidRunMeta'
}

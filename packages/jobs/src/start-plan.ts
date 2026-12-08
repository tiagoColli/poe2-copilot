import { createHash } from 'node:crypto'
import type { Redactor } from '@poe2/core'
import type { ActiveRunKey, RunQueue, RunTrigger } from '@poe2/db'
import type { Job } from './define.ts'
import type { JobList } from './list.ts'
import { MAX_STARTED_BY_LENGTH, RUN_META_KEY } from './run-meta.ts'

export const MAX_RUN_KEY_LENGTH = 200

export type StartScope = 'all' | 'chat'

export type StartIssue = { path: PropertyKey[]; message: string }

export type StartRefusal = {
  refused:
    | 'unknown_job'
    | 'not_on_demand'
    | 'invalid_params'
    | 'bad_run_key'
    | 'queue_missing'
    | 'busy'
  message: string
  issues?: StartIssue[]
}

export type StartPlan = {
  job: Job
  /** Hashed into the advisory lock that makes two starts of one key wait for each other. */
  lockKey: string
  key: ActiveRunKey
  /** What pg-boss gets: the params as given, plus `_run`. */
  data: Record<string, unknown>
  queue: Omit<RunQueue, 'jobId'>
}

export type StartOptions = {
  trigger: RunTrigger
  by: string | null
  scope: StartScope
  now: Date
  redactor: Pick<Redactor, 'value'>
}

function refusal(
  refused: StartRefusal['refused'],
  message: string,
  issues?: StartIssue[],
): StartRefusal {
  return issues === undefined
    ? { refused, message }
    : { refused, message, issues }
}

export function cleanStartedBy(by: string | null): string | null {
  if (by === null) return null
  let out = ''
  for (const char of by.replaceAll('\u0000', '')) {
    if (out.length + char.length > MAX_STARTED_BY_LENGTH) break
    out += char
  }
  return out === '' ? null : out
}

function isText(value: string): boolean {
  return value.isWellFormed() && !value.includes('\u0000')
}

function badText(value: unknown, path: PropertyKey[] = []): StartIssue[] {
  if (typeof value === 'string') {
    return isText(value)
      ? []
      : [{ path, message: 'not valid text (NUL or a lone surrogate)' }]
  }
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, i) => badText(item, [...path, i]))
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).every(isText)
      ? []
      : [{ path, message: 'a key is not valid text (NUL or a lone surrogate)' }]
    return [
      ...keys,
      ...Object.entries(value).flatMap(([key, item]) =>
        badText(item, [...path, key]),
      ),
    ]
  }
  return []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function digest(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

type JobData = Parameters<NonNullable<Job['runKey']>>[0]

function runKeyOf(job: Job, data: JobData): string | null | StartRefusal {
  if (job.runKey === undefined) return null
  const bad = (reason: string) =>
    refusal('bad_run_key', `job ${job.name} gave a bad run key: ${reason}`)
  let key: unknown
  try {
    key = job.runKey(data)
  } catch (error) {
    return bad(error instanceof Error ? error.message : String(error))
  }
  if (typeof key !== 'string' || key === '') return bad('it is empty')
  if (!isText(key)) return bad('it is not valid text')
  if (key.length > MAX_RUN_KEY_LENGTH) {
    return bad(`it is longer than ${String(MAX_RUN_KEY_LENGTH)} characters`)
  }
  return key
}

export function planStart(
  jobs: JobList,
  name: string,
  params: unknown,
  { trigger, by, scope, now, redactor }: StartOptions,
): StartPlan | StartRefusal {
  const job = jobs.get(name)
  if (job === undefined || (scope === 'chat' && job.chat !== true)) {
    return refusal('unknown_job', `unknown job: ${name}`)
  }
  if (job.runLog === false) {
    return refusal(
      'not_on_demand',
      `job ${name} writes no run log, so it cannot be started on demand`,
    )
  }
  const given = params === undefined ? {} : params
  const parsed = job.data.strict().safeParse(given)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => ({
      path: issue.path,
      message: issue.message,
    }))
    return refusal('invalid_params', `invalid params for job ${name}`, issues)
  }
  const textIssues = badText(given)
  if (textIssues.length > 0) {
    return refusal(
      'invalid_params',
      `invalid params for job ${name}`,
      textIssues,
    )
  }
  const fields = isRecord(given) ? given : {}
  const rawKey = runKeyOf(job, parsed.data)
  if (rawKey !== null && typeof rawKey !== 'string') return rawKey
  const runKey = rawKey === null ? null : digest(rawKey)

  const source = job.source ?? null
  const dataset = job.dataset ?? null
  const keyParts =
    source === null && dataset === null ? [name] : [source ?? '', dataset ?? '']
  const startedBy = cleanStartedBy(by)
  return {
    job,
    lockKey: JSON.stringify([keyParts, runKey]),
    key: { job: name, source, dataset, runKey },
    data: {
      ...fields,
      [RUN_META_KEY]:
        startedBy === null ? { trigger } : { trigger, by: startedBy },
    },
    queue: {
      job: name,
      source,
      dataset,
      trigger,
      startedBy,
      params: redactor.value(given),
      startedAt: now,
      runKey,
    },
  }
}

export function isRefusal(
  value: StartPlan | StartRefusal,
): value is StartRefusal {
  return 'refused' in value
}

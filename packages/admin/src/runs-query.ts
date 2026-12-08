import {
  RUN_STATUSES,
  RUN_TRIGGERS,
  type RunsBetweenOptions,
  type ShownStatus,
  type RunTrigger,
} from '@poe2/db'
import { manualDate, toInstant } from '@poe2/jobs'

export type QueryIssue = { field: string; message: string }

const KEYS = [
  'job',
  'source',
  'dataset',
  'status',
  'trigger',
  'from',
  'to',
  'limit',
  'includeChildren',
] as const
const STATUSES: readonly string[] = [...RUN_STATUSES, 'abandoned']
const TRIGGERS: readonly string[] = RUN_TRIGGERS
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

/**
 * The query string of the runs list, checked. `to` is exclusive, so one day is
 * `from=D&to=D+1`; a missing `to` is now and a missing `from` is a week before it.
 */
export function parseRunsQuery(
  params: URLSearchParams,
  now: Date,
): RunsBetweenOptions | { issues: QueryIssue[] } {
  const issues: QueryIssue[] = []
  const values = new Map<string, string>()
  for (const key of new Set(params.keys())) {
    if (!(KEYS as readonly string[]).includes(key)) {
      issues.push({ field: key, message: `unknown filter ${key}` })
    } else if (params.getAll(key).length > 1) {
      issues.push({ field: key, message: `${key} given twice` })
    } else {
      values.set(key, params.get(key) ?? '')
    }
  }

  function date(field: 'from' | 'to'): Date | undefined {
    const text = values.get(field)
    if (text === undefined) return undefined
    if (!manualDate.safeParse(text).success) {
      issues.push({
        field,
        message: `${field} must be YYYY-MM-DD or an ISO time with seconds and Z or an offset`,
      })
      return undefined
    }
    return toInstant(text)
  }

  const explicitTo = date('to')
  const to = explicitTo ?? now
  const explicitFrom = date('from')
  const from = explicitFrom ?? new Date(to.getTime() - WEEK_MS)
  if (
    !issues.some(issue => issue.field === 'from' || issue.field === 'to') &&
    from.getTime() >= to.getTime()
  ) {
    issues.push({ field: 'from', message: 'from must be before to' })
  }

  const options: RunsBetweenOptions = { from, to, now }

  const job = values.get('job')
  if (job !== undefined) {
    if (job === '')
      issues.push({ field: 'job', message: 'job must not be empty' })
    else options.job = job
  }
  const source = values.get('source')
  if (source !== undefined) options.source = source === '' ? null : source
  const dataset = values.get('dataset')
  if (dataset !== undefined) options.dataset = dataset === '' ? null : dataset

  const status = values.get('status')
  if (status !== undefined) {
    if (STATUSES.includes(status)) options.status = status as ShownStatus
    else {
      issues.push({
        field: 'status',
        message: `status must be one of ${STATUSES.join(', ')}`,
      })
    }
  }
  const trigger = values.get('trigger')
  if (trigger !== undefined) {
    if (TRIGGERS.includes(trigger)) options.trigger = trigger as RunTrigger
    else {
      issues.push({
        field: 'trigger',
        message: `trigger must be one of ${TRIGGERS.join(', ')}`,
      })
    }
  }

  const limit = values.get('limit')
  if (limit === undefined) options.limit = DEFAULT_LIMIT
  else if (
    /^\d+$/.test(limit) &&
    Number(limit) >= 1 &&
    Number(limit) <= MAX_LIMIT
  ) {
    options.limit = Number(limit)
  } else {
    issues.push({
      field: 'limit',
      message: `limit must be an integer from 1 to ${String(MAX_LIMIT)}`,
    })
  }

  const children = values.get('includeChildren')
  if (children !== undefined) {
    if (children === 'true' || children === 'false') {
      options.includeChildren = children === 'true'
    } else {
      issues.push({
        field: 'includeChildren',
        message: 'includeChildren must be true or false',
      })
    }
  }
  if (issues.length > 0) return { issues }
  return options
}

import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { Db } from './client.ts'
import {
  eventColumns,
  runColumns,
  type RunEventRecord,
  type RunRecord,
} from './run-store.ts'
import {
  ingestEvents,
  ingestRuns,
  type RunStatus,
  type RunTrigger,
} from './schema/index.ts'

export const EVENT_RETENTION_DAYS = 30

export type ShownStatus = RunStatus | 'abandoned'

export type RunView = Omit<RunRecord, 'status'> & { status: ShownStatus }

export type RunHealth = {
  job: string
  source: string | null
  dataset: string | null
  lastRun: RunView
  lastSuccess: RunView | null
  failuresInRow: number
}

export type RunWithDetails = {
  run: RunView
  /** Oldest first; with `eventLimit`, only the newest that many. */
  events: RunEventRecord[]
  eventCount: number
  children: RunView[]
}

function shownStatus(now: Date): SQL<ShownStatus> {
  return sql<ShownStatus>`case when ${ingestRuns.status} in ('running', 'queued') and ${ingestRuns.expiresAt} <= ${now}::timestamptz then 'abandoned' else ${ingestRuns.status} end`
}

function viewColumns(now: Date) {
  return { ...runColumns, status: shownStatus(now) }
}

function sameAs(column: AnyPgColumn, value: string | null): SQL {
  return sql`${column} is not distinct from ${value}`
}

export async function runHealth(
  db: Db,
  { now, job, source }: { now: Date; job?: string; source?: string | null },
): Promise<RunHealth[]> {
  const filters = sql.join(
    [
      job === undefined ? sql`true` : sql`r.job = ${job}`,
      source === undefined
        ? sql`true`
        : sql`coalesce(r.source, '') = coalesce(${source}::text, '')`,
    ],
    sql` and `,
  )
  const key = sql`coalesce(r.source, '') = k.source and coalesce(r.dataset, '') = k.dataset`
  const result = await db.execute<{
    job: string
    source: string | null
    dataset: string | null
    last_id: string
    success_id: string | null
    failures_in_row: number
  }>(sql`
    with recursive keys as (
      (select r.job, coalesce(r.source, '') as source,
          coalesce(r.dataset, '') as dataset
        from ${ingestRuns} r where ${filters}
        order by r.job, coalesce(r.source, ''), coalesce(r.dataset, '')
        limit 1)
      union all
      select n.job, n.source, n.dataset from keys k cross join lateral (
        select r.job, coalesce(r.source, '') as source,
          coalesce(r.dataset, '') as dataset
        from ${ingestRuns} r
        where (r.job, coalesce(r.source, ''), coalesce(r.dataset, ''))
            > (k.job, k.source, k.dataset)
          and ${filters}
        order by r.job, coalesce(r.source, ''), coalesce(r.dataset, '')
        limit 1
      ) n
    )
    select k.job, nullif(k.source, '') as source,
      nullif(k.dataset, '') as dataset, l.id as last_id, s.id as success_id,
      f.failures as failures_in_row
    from keys k
    cross join lateral (
      select r.id from ${ingestRuns} r
      where r.job = k.job and ${key}
      order by r.started_at desc, r.id desc limit 1
    ) l
    left join lateral (
      select r.id, r.started_at from ${ingestRuns} r
      where r.job = k.job and ${key} and r.status = 'succeeded'
      order by r.started_at desc, r.id desc limit 1
    ) s on true
    cross join lateral (
      select count(*)::integer as failures from ${ingestRuns} r
      where r.job = k.job and ${key}
        and (r.status in ('failed', 'expired')
          or (r.status in ('running', 'queued')
            and r.expires_at <= ${now}::timestamptz))
        and (s.id is null or (r.started_at, r.id) > (s.started_at, s.id))
    ) f
    order by k.job, k.source, k.dataset`)

  const ids = result.rows.flatMap(row =>
    row.success_id === null ? [row.last_id] : [row.last_id, row.success_id],
  )
  if (ids.length === 0) return []
  const views = await db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(inArray(ingestRuns.id, ids))
  const byId = new Map(views.map(view => [view.id, view]))
  const view = (id: string): RunView => {
    const found = byId.get(id)
    if (found === undefined) throw new Error(`run ${id} disappeared`)
    return found
  }

  return result.rows.map(row => ({
    job: row.job,
    source: row.source,
    dataset: row.dataset,
    lastRun: view(row.last_id),
    lastSuccess: row.success_id === null ? null : view(row.success_id),
    failuresInRow: row.failures_in_row,
  }))
}

export type RunsBetweenOptions = {
  from: Date
  to: Date
  now: Date
  job?: string
  source?: string | null
  dataset?: string | null
  status?: ShownStatus
  trigger?: RunTrigger
  includeChildren?: boolean
  limit?: number
}

export async function runsBetween(
  db: Db,
  {
    from,
    to,
    now,
    job,
    source,
    dataset,
    status,
    trigger,
    includeChildren = false,
    limit = 200,
  }: RunsBetweenOptions,
): Promise<RunView[]> {
  const shown = shownStatus(now)
  const filters = [
    gte(ingestRuns.startedAt, from),
    lt(ingestRuns.startedAt, to),
    job === undefined ? undefined : eq(ingestRuns.job, job),
    source === undefined ? undefined : sameAs(ingestRuns.source, source),
    dataset === undefined ? undefined : sameAs(ingestRuns.dataset, dataset),
    status === undefined ? undefined : sql`${shown} = ${status}`,
    trigger === undefined ? undefined : eq(ingestRuns.trigger, trigger),
    includeChildren ? undefined : isNull(ingestRuns.parentRunId),
  ]
  return db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(and(...filters))
    .orderBy(desc(ingestRuns.startedAt), desc(ingestRuns.id))
    .limit(limit)
}

export async function getRun(
  db: Db,
  id: string,
  now: Date,
  { eventLimit }: { eventLimit?: number } = {},
): Promise<RunWithDetails | undefined> {
  const [run] = await db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(eq(ingestRuns.id, id))
  if (run === undefined) return undefined
  const newestFirst = db
    .select(eventColumns)
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, id))
    .orderBy(desc(ingestEvents.time), desc(ingestEvents.id))
  const events = (
    await (eventLimit === undefined
      ? newestFirst
      : newestFirst.limit(eventLimit))
  ).reverse()
  const eventCount =
    eventLimit === undefined || events.length < eventLimit
      ? events.length
      : await db.$count(ingestEvents, eq(ingestEvents.runId, id))
  const children = await db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(eq(ingestRuns.parentRunId, id))
    .orderBy(asc(ingestRuns.startedAt), asc(ingestRuns.id))
  return { run, events, eventCount, children }
}

export async function purgeRunEvents(db: Db, before: Date): Promise<number> {
  const result = await db
    .delete(ingestEvents)
    .where(lt(ingestEvents.time, before))
  return result.rowCount ?? 0
}

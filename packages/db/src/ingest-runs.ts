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
  events: RunEventRecord[]
  children: RunView[]
}

function shownStatus(now: Date): SQL<ShownStatus> {
  return sql<ShownStatus>`case when ${ingestRuns.status} = 'running' and ${ingestRuns.expiresAt} <= ${now}::timestamptz then 'abandoned' else ${ingestRuns.status} end`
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
  const filters = [
    job === undefined ? sql`true` : sql`job = ${job}`,
    source === undefined
      ? sql`true`
      : sql`source is not distinct from ${source}`,
  ]
  const result = await db.execute<{
    job: string
    source: string | null
    dataset: string | null
    last_id: string
    success_id: string | null
    failures_in_row: number
  }>(sql`
    with runs as (
      select id, job, source, dataset, status, started_at,
        case when status = 'running' and expires_at <= ${now}::timestamptz
          then 'abandoned' else status end as shown
      from ${ingestRuns}
      where ${sql.join(filters, sql` and `)}
    ),
    last_runs as (
      select distinct on (job, source, dataset) job, source, dataset, id
      from runs order by job, source, dataset, started_at desc, id desc
    ),
    successes as (
      select distinct on (job, source, dataset) job, source, dataset, id, started_at
      from runs where status = 'succeeded'
      order by job, source, dataset, started_at desc, id desc
    )
    select l.job, l.source, l.dataset, l.id as last_id, s.id as success_id,
      (select count(*) from runs f
        where f.job = l.job
          and f.source is not distinct from l.source
          and f.dataset is not distinct from l.dataset
          and f.shown in ('failed', 'expired', 'abandoned')
          and (s.id is null or (f.started_at, f.id) > (s.started_at, s.id))
      )::integer as failures_in_row
    from last_runs l
    left join successes s on s.job = l.job
      and s.source is not distinct from l.source
      and s.dataset is not distinct from l.dataset
    order by l.job, l.source nulls first, l.dataset nulls first`)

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
): Promise<RunWithDetails | undefined> {
  const [run] = await db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(eq(ingestRuns.id, id))
  if (run === undefined) return undefined
  const events = await db
    .select(eventColumns)
    .from(ingestEvents)
    .where(eq(ingestEvents.runId, id))
    .orderBy(asc(ingestEvents.time), asc(ingestEvents.id))
  const children = await db
    .select(viewColumns(now))
    .from(ingestRuns)
    .where(eq(ingestRuns.parentRunId, id))
    .orderBy(asc(ingestRuns.startedAt), asc(ingestRuns.id))
  return { run, events, children }
}

export async function purgeRunEvents(db: Db, before: Date): Promise<number> {
  const deleted = await db
    .delete(ingestEvents)
    .where(lt(ingestEvents.time, before))
    .returning({ id: ingestEvents.id })
  return deleted.length
}

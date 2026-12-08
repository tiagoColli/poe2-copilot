import { and, asc, eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import {
  ingestEvents,
  ingestRuns,
  type EventLevel,
  type RunStatus,
  type RunTrigger,
} from './schema/index.ts'

export class RunLogError extends Error {
  override name = 'RunLogError'
}

export type RunCounts = {
  fetched: number
  upserted: number
  deleted: number
  skipped: number
}

export type RunOpen = {
  jobId: string
  job: string
  source: string | null
  dataset: string | null
  trigger: RunTrigger
  startedBy: string | null
  params: unknown
  attempt: number
  startedAt: Date
  expiresAt: Date
}

export type RunQueue = Omit<RunOpen, 'attempt' | 'expiresAt'> & {
  runKey: string | null
}

export type ChildOpen = {
  dataset: string
  attempt: number
  startedAt: Date
}

export type RunClose = {
  attempt: number
  status: Exclude<RunStatus, 'running' | 'queued'>
  finishedAt: Date
  counts: RunCounts
  sourceVersion: string | null
  rawHash: string | null
  error: unknown
}

export type RunEventInput = {
  time: Date
  level: EventLevel
  step: string
  message: string
  data?: unknown
}

export type RunRecord = RunCounts & {
  id: string
  parentRunId: string | null
  jobId: string | null
  job: string
  source: string | null
  dataset: string | null
  trigger: RunTrigger
  startedBy: string | null
  params: unknown
  status: RunStatus
  attempt: number
  startedAt: Date
  finishedAt: Date | null
  expiresAt: Date
  sourceVersion: string | null
  rawHash: string | null
  cost: Record<string, number>
  error: unknown
  runKey: string | null
}

export type RunEventRecord = {
  id: string
  runId: string
  time: Date
  level: EventLevel
  step: string
  message: string
  data: unknown
}

export type StoredRun = { run: RunRecord; events: RunEventRecord[] }

export type RunStore = {
  /** Writes the run of a pg-boss job no worker has taken yet; returns its id. */
  queue(run: RunQueue): Promise<string>
  /** Opens the run of a pg-boss job, takes over its queued run, or resumes it for a later attempt; returns its id. */
  open(run: RunOpen): Promise<string>
  /** Opens the dataset child of a run, or resumes it for a later attempt; returns its id. */
  openChild(parentId: string, child: ChildOpen): Promise<string>
  /** False when a later attempt owns the run or this attempt already closed it: only an event is written. */
  close(runId: string, close: RunClose): Promise<boolean>
  event(runId: string, event: RunEventInput): Promise<void>
  /** Adds to the run and, for a child, to its parent. */
  addCost(runId: string, cost: Readonly<Record<string, number>>): Promise<void>
  get(runId: string): Promise<StoredRun | undefined>
}

export const QUEUED_RUN_TTL_SECONDS = 1_209_600

export function queuedRunExpiry(startedAt: Date): Date {
  return new Date(startedAt.getTime() + QUEUED_RUN_TTL_SECONDS * 1000)
}

export function queuedTwiceMessage(jobId: string): string {
  return `run for job ${jobId} already exists`
}

export const ZERO_COUNTS: Readonly<RunCounts> = {
  fetched: 0,
  upserted: 0,
  deleted: 0,
  skipped: 0,
}

export function lateCloseMessage(attempt: number, status: string): string {
  return `attempt ${String(attempt)} ended after the next attempt started: ${status}`
}

export function closedAgainMessage(attempt: number, status: string): string {
  return `attempt ${String(attempt)} closed again: ${status}`
}

export function alreadyAtMessage(runId: string, attempt: number): string {
  return `run ${runId} is already at attempt ${String(attempt)}`
}

function jsonOrNull(value: unknown) {
  return value === null || value === undefined ? sql`null` : value
}

function isForeignKeyError(error: unknown): boolean {
  const cause: unknown = error instanceof Error ? error.cause : undefined
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { code?: unknown }).code === '23503'
  )
}

export const runColumns = {
  id: ingestRuns.id,
  parentRunId: ingestRuns.parentRunId,
  jobId: ingestRuns.jobId,
  job: ingestRuns.job,
  source: ingestRuns.source,
  dataset: ingestRuns.dataset,
  trigger: ingestRuns.trigger,
  startedBy: ingestRuns.startedBy,
  params: ingestRuns.params,
  status: ingestRuns.status,
  attempt: ingestRuns.attempt,
  startedAt: ingestRuns.startedAt,
  finishedAt: ingestRuns.finishedAt,
  expiresAt: ingestRuns.expiresAt,
  fetched: ingestRuns.fetched,
  upserted: ingestRuns.upserted,
  deleted: ingestRuns.deleted,
  skipped: ingestRuns.skipped,
  sourceVersion: ingestRuns.sourceVersion,
  rawHash: ingestRuns.rawHash,
  cost: ingestRuns.cost,
  error: ingestRuns.error,
  runKey: ingestRuns.runKey,
}

export const eventColumns = {
  id: ingestEvents.id,
  runId: ingestEvents.runId,
  time: ingestEvents.time,
  level: ingestEvents.level,
  step: ingestEvents.step,
  message: ingestEvents.message,
  data: ingestEvents.data,
}

export function createRunStore(db: Db): RunStore {
  async function currentAttempt(
    where: ReturnType<typeof eq>,
  ): Promise<{ id: string; attempt: number } | undefined> {
    const [row] = await db
      .select({ id: ingestRuns.id, attempt: ingestRuns.attempt })
      .from(ingestRuns)
      .where(where)
    return row
  }

  async function event(runId: string, input: RunEventInput): Promise<void> {
    try {
      await db.insert(ingestEvents).values({
        runId,
        time: input.time,
        level: input.level,
        step: input.step,
        message: input.message,
        data: jsonOrNull(input.data),
      })
    } catch (error) {
      if (isForeignKeyError(error)) {
        throw new RunLogError(`run ${runId} not found`, { cause: error })
      }
      throw error
    }
  }

  return {
    async queue(run) {
      const [row] = await db
        .insert(ingestRuns)
        .values({
          ...run,
          params: run.params ?? {},
          status: 'queued',
          attempt: 0,
          expiresAt: queuedRunExpiry(run.startedAt),
        })
        .onConflictDoNothing({ target: ingestRuns.jobId })
        .returning({ id: ingestRuns.id })
      if (row === undefined) {
        throw new RunLogError(queuedTwiceMessage(run.jobId))
      }
      return row.id
    },

    async open(run) {
      const [row] = await db
        .insert(ingestRuns)
        .values({ ...run, params: run.params ?? {}, status: 'running' })
        .onConflictDoUpdate({
          target: ingestRuns.jobId,
          set: {
            attempt: sql`excluded.attempt`,
            status: 'running',
            startedAt: sql`case when ${ingestRuns.attempt} = 0 then excluded.started_at else ${ingestRuns.startedAt} end`,
            expiresAt: sql`excluded.expires_at`,
            finishedAt: null,
            error: sql`null`,
            ...ZERO_COUNTS,
            sourceVersion: null,
            rawHash: null,
          },
          setWhere: sql`${ingestRuns.attempt} < excluded.attempt`,
        })
        .returning({ id: ingestRuns.id })
      if (row !== undefined) return row.id
      const current = await currentAttempt(eq(ingestRuns.jobId, run.jobId))
      if (current === undefined) {
        throw new RunLogError(`run for job ${run.jobId} was not written`)
      }
      throw new RunLogError(alreadyAtMessage(current.id, current.attempt))
    },

    async openChild(parentId, child) {
      const result = await db.execute<{ id: string }>(sql`
        insert into ${ingestRuns} (parent_run_id, job, source, dataset, trigger,
          started_by, status, attempt, started_at, expires_at)
        select id, job, source, ${child.dataset}::text, trigger, started_by,
          'running', ${child.attempt}::integer, ${child.startedAt}::timestamptz,
          expires_at
        from ${ingestRuns} where id = ${parentId}::uuid
        on conflict (parent_run_id, dataset) do update set
          attempt = excluded.attempt, status = 'running',
          expires_at = excluded.expires_at, finished_at = null, error = null,
          fetched = 0, upserted = 0, deleted = 0, skipped = 0,
          source_version = null, raw_hash = null, updated_at = now()
        where ${ingestRuns}.attempt < excluded.attempt
        returning id`)
      const [row] = result.rows
      if (row !== undefined) return row.id
      const [current] = await db
        .select({ id: ingestRuns.id, attempt: ingestRuns.attempt })
        .from(ingestRuns)
        .where(
          and(
            eq(ingestRuns.parentRunId, parentId),
            eq(ingestRuns.dataset, child.dataset),
          ),
        )
      if (current === undefined) {
        throw new RunLogError(`run ${parentId} not found`)
      }
      throw new RunLogError(alreadyAtMessage(current.id, current.attempt))
    },

    async close(runId, close) {
      const rows = await db
        .update(ingestRuns)
        .set({
          status: close.status,
          finishedAt: close.finishedAt,
          ...close.counts,
          sourceVersion: close.sourceVersion,
          rawHash: close.rawHash,
          error: jsonOrNull(close.error),
        })
        .where(
          and(
            eq(ingestRuns.id, runId),
            eq(ingestRuns.attempt, close.attempt),
            eq(ingestRuns.status, 'running'),
          ),
        )
        .returning({ id: ingestRuns.id })
      if (rows.length > 0) return true
      const current = await currentAttempt(eq(ingestRuns.id, runId))
      await event(runId, {
        time: close.finishedAt,
        level: 'warn',
        step: 'run',
        message:
          current?.attempt === close.attempt
            ? closedAgainMessage(close.attempt, close.status)
            : lateCloseMessage(close.attempt, close.status),
      })
      return false
    },

    event,

    async addCost(runId, cost) {
      await db.execute(sql`
        update ${ingestRuns} as r set cost = (
          select coalesce(jsonb_object_agg(s.key, s.total), '{}'::jsonb)
          from (
            select key, sum(value::numeric) as total from (
              select key, value from jsonb_each_text(r.cost)
              union all
              select key, value from jsonb_each_text(${JSON.stringify(cost)}::jsonb)
            ) as parts group by key
          ) as s
        ), updated_at = now()
        where r.id = ${runId}::uuid
          or r.id = (select parent_run_id from ${ingestRuns} where id = ${runId}::uuid)`)
    },

    async get(runId) {
      const [run] = await db
        .select(runColumns)
        .from(ingestRuns)
        .where(eq(ingestRuns.id, runId))
      if (run === undefined) return undefined
      const events = await db
        .select(eventColumns)
        .from(ingestEvents)
        .where(eq(ingestEvents.runId, runId))
        .orderBy(asc(ingestEvents.time), asc(ingestEvents.id))
      return { run, events }
    },
  }
}

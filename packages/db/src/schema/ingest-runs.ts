import { sql, type SQL } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const RUN_TRIGGERS = ['cron', 'admin', 'cli', 'tool'] as const
export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'expired',
] as const
export const EVENT_LEVELS = ['debug', 'info', 'warn', 'error'] as const

export type RunTrigger = (typeof RUN_TRIGGERS)[number]
export type RunStatus = (typeof RUN_STATUSES)[number]
export type EventLevel = (typeof EVENT_LEVELS)[number]

function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map(v => `'${v}'`).join(', '))})`
}

export const ingestRuns = pgTable(
  'ingest_runs',
  {
    id: id(),
    parentRunId: uuid().references((): AnyPgColumn => ingestRuns.id),
    jobId: uuid().unique(),
    job: text().notNull(),
    source: text(),
    dataset: text(),
    trigger: text().$type<RunTrigger>().notNull(),
    startedBy: text(),
    params: jsonb().$type<unknown>().notNull().default({}),
    status: text().$type<RunStatus>().notNull(),
    attempt: integer().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    fetched: integer().notNull().default(0),
    upserted: integer().notNull().default(0),
    deleted: integer().notNull().default(0),
    skipped: integer().notNull().default(0),
    sourceVersion: text(),
    rawHash: text(),
    cost: jsonb().$type<Record<string, number>>().notNull().default({}),
    error: jsonb().$type<unknown>(),
    runKey: text(),
    ...timestamps,
  },
  t => [
    unique().on(t.parentRunId, t.dataset),
    index('ingest_runs_key_index').on(
      t.job,
      sql`coalesce(${t.source}, '')`,
      sql`coalesce(${t.dataset}, '')`,
      t.startedAt.desc(),
      t.id.desc(),
    ),
    index().on(t.startedAt),
    index('ingest_runs_open_index')
      .on(
        sql`coalesce(${t.source}, '')`,
        sql`coalesce(${t.dataset}, '')`,
        t.job,
        sql`coalesce(${t.runKey}, '')`,
      )
      .where(sql`${t.parentRunId} is null and ${t.status} <> 'succeeded'`),
    check('ingest_runs_trigger_check', oneOf(t.trigger, RUN_TRIGGERS)),
    check('ingest_runs_status_check', oneOf(t.status, RUN_STATUSES)),
    check('ingest_runs_source_check', sql`${t.source} <> ''`),
    check('ingest_runs_dataset_check', sql`${t.dataset} <> ''`),
    check('ingest_runs_run_key_check', sql`${t.runKey} <> ''`),
    check(
      'ingest_runs_child_dataset_check',
      sql`${t.parentRunId} is null or ${t.dataset} is not null`,
    ),
    check(
      'ingest_runs_top_job_id_check',
      sql`${t.parentRunId} is not null or ${t.jobId} is not null`,
    ),
  ],
)

export const ingestEvents = pgTable(
  'ingest_events',
  {
    id: id(),
    runId: uuid()
      .notNull()
      .references(() => ingestRuns.id, { onDelete: 'cascade' }),
    time: timestamp({ withTimezone: true }).notNull(),
    level: text().$type<EventLevel>().notNull(),
    step: text().notNull(),
    message: text().notNull(),
    data: jsonb().$type<unknown>(),
    ...timestamps,
  },
  t => [
    index().on(t.runId, t.time, t.id),
    index().on(t.time),
    check('ingest_events_level_check', oneOf(t.level, EVENT_LEVELS)),
  ],
)

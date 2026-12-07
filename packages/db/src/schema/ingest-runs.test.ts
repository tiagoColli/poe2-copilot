import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import { ingestEvents, ingestRuns } from './index.ts'

async function ddl(table: Parameters<typeof createTableSql>[0]) {
  return (await createTableSql(table)).join('\n')
}

describe('ingest_runs and ingest_events', () => {
  test('ingest_runs has every run-log column with its type and nullability', async () => {
    const sql = await ddl(ingestRuns)
    expect(sql).toMatch(/^CREATE TABLE "ingest_runs" \(/)
    const columns = [
      '"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL',
      '"parent_run_id" uuid,',
      '"job_id" uuid,',
      '"job" text NOT NULL',
      '"source" text,',
      '"dataset" text,',
      '"trigger" text NOT NULL',
      '"started_by" text,',
      `"params" jsonb DEFAULT '{}'::jsonb NOT NULL`,
      '"status" text NOT NULL',
      '"attempt" integer NOT NULL',
      '"started_at" timestamp with time zone NOT NULL',
      '"finished_at" timestamp with time zone,',
      '"expires_at" timestamp with time zone NOT NULL',
      '"fetched" integer DEFAULT 0 NOT NULL',
      '"upserted" integer DEFAULT 0 NOT NULL',
      '"deleted" integer DEFAULT 0 NOT NULL',
      '"skipped" integer DEFAULT 0 NOT NULL',
      '"source_version" text,',
      '"raw_hash" text,',
      `"cost" jsonb DEFAULT '{}'::jsonb NOT NULL`,
      '"error" jsonb,',
      '"created_at" timestamp with time zone DEFAULT now() NOT NULL',
      '"updated_at" timestamp with time zone DEFAULT now() NOT NULL',
    ]
    for (const column of columns) expect(sql).toContain(column)
    expect(sql).not.toMatch(/"(started_at|finished_at|expires_at)"[^,\n]*now/)

    expect(sql).toMatch(/UNIQUE\("job_id"\)/)
    expect(sql).toMatch(/UNIQUE\("parent_run_id","dataset"\)/)
    expect(sql).toMatch(
      /FOREIGN KEY \("parent_run_id"\) REFERENCES "public"\."ingest_runs"\("id"\)/,
    )
    expect(sql).toContain(
      `CREATE INDEX "ingest_runs_key_index" ON "ingest_runs" USING btree ("job",coalesce("source", ''),coalesce("dataset", ''),"started_at" DESC NULLS LAST,"id" DESC NULLS LAST)`,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "ingest_runs" USING btree \("started_at"\)/,
    )
    expect(sql).not.toMatch(/USING btree \("parent_run_id"\)/)
  })

  test('run_key is nullable text and open runs have a partial index by key', async () => {
    const sql = await ddl(ingestRuns)
    expect(sql).toContain('"run_key" text,')
    expect(sql).toContain(
      `CREATE INDEX "ingest_runs_open_index" ON "ingest_runs" USING btree (coalesce("source", ''),coalesce("dataset", ''),"job",coalesce("run_key", '')) WHERE "ingest_runs"."parent_run_id" is null and "ingest_runs"."status" <> 'succeeded'`,
    )
  })

  test('ingest_events has run, time, level, step, message, data and cascades on run delete', async () => {
    const sql = await ddl(ingestEvents)
    expect(sql).toMatch(/^CREATE TABLE "ingest_events" \(/)
    const columns = [
      '"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL',
      '"run_id" uuid NOT NULL',
      '"time" timestamp with time zone NOT NULL',
      '"level" text NOT NULL',
      '"step" text NOT NULL',
      '"message" text NOT NULL',
      '"data" jsonb,',
      '"created_at" timestamp with time zone DEFAULT now() NOT NULL',
    ]
    for (const column of columns) expect(sql).toContain(column)
    expect(sql).toMatch(
      /FOREIGN KEY \("run_id"\) REFERENCES "public"\."ingest_runs"\("id"\) ON DELETE cascade/,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "ingest_events" USING btree \("run_id","time","id"\)/,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "ingest_events" USING btree \("time"\)/,
    )
  })

  test('trigger, status and level are limited by check constraints', async () => {
    const runs = await ddl(ingestRuns)
    const events = await ddl(ingestEvents)
    expect(runs).toContain(
      `CHECK ("ingest_runs"."trigger" in ('cron', 'admin', 'cli', 'tool'))`,
    )
    expect(runs).toContain(
      `CHECK ("ingest_runs"."status" in ('queued', 'running', 'succeeded', 'failed', 'expired'))`,
    )
    expect(runs).toContain(`CHECK ("ingest_runs"."run_key" <> '')`)
    expect(runs).toContain(
      `CHECK ("ingest_runs"."parent_run_id" is null or "ingest_runs"."dataset" is not null)`,
    )
    expect(runs).toContain(
      `CHECK ("ingest_runs"."parent_run_id" is not null or "ingest_runs"."job_id" is not null)`,
    )
    expect(runs).toContain(`CHECK ("ingest_runs"."source" <> '')`)
    expect(runs).toContain(`CHECK ("ingest_runs"."dataset" <> '')`)
    expect(runs).not.toContain("'abandoned'")
    expect(events).toContain(
      `CHECK ("ingest_events"."level" in ('debug', 'info', 'warn', 'error'))`,
    )
  })
})

import { sql, type SQL } from 'drizzle-orm'
import type { Db } from './client.ts'
import { ingestRuns } from './schema/index.ts'

export type ActiveRunKey = {
  job: string
  source: string | null
  dataset: string | null
  runKey: string | null
}

export type ActiveRun = { runId: string; jobId: string }

function liveJob(bossSchema: string, name: SQL, jobId: SQL): SQL {
  return sql`select 1 from ${sql.identifier(bossSchema)}.job j
    where j.name = ${name} and j.id = ${jobId}
      and j.state in ('created', 'retry', 'active')`
}

export async function isJobLive(
  db: Db,
  {
    name,
    jobId,
    bossSchema,
  }: { name: string; jobId: string; bossSchema: string },
): Promise<boolean> {
  const result = await db.execute<{ live: boolean }>(
    sql`select exists (${liveJob(bossSchema, sql`${name}`, sql`${jobId}::uuid`)}) as live`,
  )
  return result.rows[0]?.live === true
}

export async function findActiveRun(
  db: Db,
  {
    key,
    now,
    bossSchema,
  }: { key: ActiveRunKey; now: Date; bossSchema: string },
): Promise<ActiveRun | undefined> {
  const byName =
    key.source === null && key.dataset === null
      ? sql`and r.job = ${key.job}`
      : sql``
  const result = await db.execute<{ id: string; job_id: string }>(sql`
    select r.id, r.job_id from ${ingestRuns} r
    where r.parent_run_id is null
      and r.status <> 'succeeded'
      and coalesce(r.source, '') = coalesce(${key.source}::text, '')
      and coalesce(r.dataset, '') = coalesce(${key.dataset}::text, '')
      ${byName}
      and coalesce(r.run_key, '') = coalesce(${key.runKey}::text, '')
      and (
        exists (${liveJob(bossSchema, sql`r.job`, sql`r.job_id`)})
        or (r.status = 'running' and r.expires_at > ${now}::timestamptz)
      )
    order by r.started_at desc, r.id desc
    limit 1`)
  const [row] = result.rows
  return row === undefined ? undefined : { runId: row.id, jobId: row.job_id }
}

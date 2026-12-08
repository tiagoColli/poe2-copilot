import { sql } from 'drizzle-orm'
import type { Db } from './client.ts'

export type RegisteredSchedule = {
  name: string
  key: string
  kind: string
  cron: string
  timezone: string | null
}

export type SchedulerState = {
  alive: boolean
  lastHeartbeat: Date | null
}

/** The schedules pg-boss holds, as the worker's `syncSchedules` registered them, ordered by name and key. */
export async function registeredSchedules(
  db: Db,
  { bossSchema }: { bossSchema: string },
): Promise<RegisteredSchedule[]> {
  const result = await db.execute<RegisteredSchedule>(sql`
    select name, key, kind, cron, timezone
    from ${sql.identifier(bossSchema)}.schedule
    order by name, key`)
  return result.rows
}

/**
 * Whether an instance that schedules is running: a row with `schedule = true`,
 * not stopped, whose heartbeat is at most twice its interval old. A crashed
 * instance keeps `stopped_on` null, so the heartbeat decides.
 */
export async function schedulerState(
  db: Db,
  { bossSchema, now }: { bossSchema: string; now: Date },
): Promise<SchedulerState> {
  const result = await db.execute<{
    alive: boolean | null
    last_heartbeat: Date | string | null
  }>(sql`
    select
      coalesce(bool_or(
        stopped_on is null
        and heartbeat_on >= ${now}::timestamptz - make_interval(secs => 2 * heartbeat_seconds)
      ), false) as alive,
      max(heartbeat_on) as last_heartbeat
    from ${sql.identifier(bossSchema)}.instance
    where schedule`)
  const [row] = result.rows
  return {
    alive: row?.alive === true,
    lastHeartbeat:
      row?.last_heartbeat == null ? null : new Date(row.last_heartbeat),
  }
}

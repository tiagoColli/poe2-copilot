import type { RegisteredSchedule } from '@poe2/db'
import { PgBoss } from 'pg-boss'

export type NextRun = { nextRun: Date | null; scheduleError: string | null }

export type SchedulePreview = (
  schedule: Pick<RegisteredSchedule, 'cron' | 'timezone'>,
  now: Date,
) => NextRun

/**
 * The next time a schedule fires, by pg-boss's own walk (cron, rrule, time
 * zones). The instance is never started and its database refuses every
 * query, so it runs no query and opens no timer.
 */
export function createSchedulePreview(
  executeSql: (text: string) => Promise<never> = () =>
    Promise.reject(new Error('schedule preview only')),
): SchedulePreview {
  const boss = new PgBoss({
    db: { executeSql },
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  })
  return ({ cron, timezone }, now) => {
    try {
      const [next] = boss.previewSchedule(cron, {
        ...(timezone === null ? {} : { tz: timezone }),
        from: now,
        count: 1,
      })
      return { nextRun: next ?? null, scheduleError: null }
    } catch (error) {
      return {
        nextRun: null,
        scheduleError: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

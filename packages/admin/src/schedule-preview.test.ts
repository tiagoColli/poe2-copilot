import { describe, expect, test } from 'vitest'
import { createSchedulePreview } from './schedule-preview.ts'

const preview = createSchedulePreview()
const utc = (cron: string) => ({ cron, timezone: 'UTC' })

describe('createSchedulePreview', () => {
  test('N1: the next run is the first occurrence strictly after now', () => {
    expect(preview(utc('0 * * * *'), new Date('2026-12-07T10:15:30Z'))).toEqual(
      {
        nextRun: new Date('2026-12-07T11:00:00Z'),
        scheduleError: null,
      },
    )
  })

  test('N2: now exactly on an occurrence gives the next one', () => {
    expect(
      preview(utc('0 * * * *'), new Date('2026-12-07T11:00:00.000Z')).nextRun,
    ).toEqual(new Date('2026-12-07T12:00:00Z'))
  })

  test('N3: a time zone moves the occurrence', () => {
    expect(
      preview(
        { cron: '0 3 * * *', timezone: 'America/Sao_Paulo' },
        new Date('2026-12-07T12:00:00Z'),
      ).nextRun,
    ).toEqual(new Date('2026-12-08T06:00:00Z'))
  })

  test('N4: a null time zone is UTC', () => {
    expect(
      preview(
        { cron: '0 3 * * *', timezone: null },
        new Date('2026-12-07T12:00:00Z'),
      ).nextRun,
    ).toEqual(new Date('2026-12-08T03:00:00Z'))
  })

  test('N5: a bad cron gives no next run and an error, without throwing', () => {
    const result = preview(utc('not a cron'), new Date('2026-12-07T12:00:00Z'))
    expect(result.nextRun).toBeNull()
    expect(result.scheduleError).toEqual(expect.any(String))
  })

  test('N6: an rrule gives its next occurrence', () => {
    expect(
      preview(
        utc('RRULE:FREQ=DAILY;BYHOUR=4;BYMINUTE=0;BYSECOND=0'),
        new Date('2026-12-07T12:00:00Z'),
      ).nextRun,
    ).toEqual(new Date('2026-12-08T04:00:00Z'))
  })

  test('N7: building and using the preview runs no query and leaves no timer open', () => {
    const queries: string[] = []
    const before = process.getActiveResourcesInfo()
    const counted = createSchedulePreview(text => {
      queries.push(text)
      return Promise.reject(new Error('no'))
    })
    counted(utc('0 * * * *'), new Date('2026-12-07T12:00:00Z'))
    expect(queries).toEqual([])
    expect(process.getActiveResourcesInfo()).toEqual(before)
  })

  test('N8: an unknown time zone gives no next run and an error', () => {
    const result = preview(
      { cron: '0 * * * *', timezone: 'Mars/Base' },
      new Date('2026-12-07T12:00:00Z'),
    )
    expect(result.nextRun).toBeNull()
    expect(result.scheduleError).toMatch(/time zone/i)
  })
})

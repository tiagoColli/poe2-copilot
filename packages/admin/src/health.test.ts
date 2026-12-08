import type { RunHealth, RunView } from '@poe2/db'
import { describe, expect, test, vi } from 'vitest'
import { buildHealth, type HealthInput } from './health.ts'

const NOW = new Date('2026-12-07T12:00:00Z')
const NEXT = new Date('2026-12-07T13:00:00Z')

function view(overrides: Partial<RunView> = {}): RunView {
  return {
    id: 'r',
    parentRunId: null,
    jobId: null,
    job: 'x',
    source: null,
    dataset: null,
    trigger: 'cron',
    startedBy: null,
    params: {},
    status: 'succeeded',
    attempt: 1,
    startedAt: NOW,
    finishedAt: NOW,
    expiresAt: NOW,
    sourceVersion: null,
    rawHash: null,
    cost: {},
    error: null,
    runKey: null,
    fetched: 0,
    upserted: 0,
    skipped: 0,
    failed: 0,
    ...overrides,
  } as RunView
}

function health(overrides: Partial<RunHealth> & { job: string }): RunHealth {
  return {
    source: null,
    dataset: null,
    lastRun: view(),
    lastSuccess: view(),
    failuresInRow: 0,
    ...overrides,
  }
}

const job = (
  name: string,
  cron: string | null = null,
  source: string | null = null,
) => ({
  name,
  description: `${name} job`,
  cron,
  source,
  dataset: null,
})

function build(input: Partial<HealthInput>) {
  return buildHealth({
    jobs: [],
    runs: [],
    schedules: [],
    now: NOW,
    nextRun: () => ({ nextRun: NEXT, scheduleError: null }),
    ...input,
  })
}

describe('buildHealth', () => {
  test('G1: a job that never ran is listed with no last run, no last success and 0 failures in a row', () => {
    expect(build({ jobs: [job('noop')] })).toEqual([
      {
        job: 'noop',
        source: null,
        dataset: null,
        known: true,
        description: 'noop job',
        cron: null,
        scheduled: false,
        nextRun: null,
        scheduleError: null,
        lastRun: null,
        lastSuccess: null,
        failuresInRow: 0,
        versionLabel: null,
      },
    ])
  })

  test('G2: a registered schedule gives the next run from the preview', () => {
    const nextRun = vi.fn(() => ({ nextRun: NEXT, scheduleError: null }))
    const registered = {
      name: 'noop',
      key: '',
      cron: '0 * * * *',
      timezone: 'Europe/Paris',
    }
    const [row] = build({
      jobs: [job('noop', '5 * * * *')],
      schedules: [
        { ...registered, key: 'before', cron: '8 * * * *' },
        registered,
        { ...registered, key: 'other', cron: '9 * * * *' },
      ],
      nextRun,
    })
    expect(nextRun).toHaveBeenCalledExactlyOnceWith(registered, NOW)
    expect(row).toMatchObject({
      cron: '5 * * * *',
      scheduled: true,
      nextRun: NEXT,
    })
  })

  test('G3: a job with a cron that the worker did not register shows scheduled false and no next run', () => {
    expect(build({ jobs: [job('leagues', '5 * * * *')] })[0]).toMatchObject({
      cron: '5 * * * *',
      scheduled: false,
      nextRun: null,
    })
  })

  test('G4: a schedule of a job that is not listed is a stray row', () => {
    expect(
      build({
        schedules: [
          { name: 'old-job', key: '', cron: '1 * * * *', timezone: null },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        job: 'old-job',
        known: false,
        source: null,
        dataset: null,
        cron: '1 * * * *',
        scheduled: true,
        nextRun: NEXT,
      }),
    ])
  })

  test('G5: each run-log key of a job is its own row, with the job’s next run', () => {
    const nextRun = vi.fn(() => ({ nextRun: NEXT, scheduleError: null }))
    const rows = build({
      nextRun,
      jobs: [job('patch-notes', '17 * * * *')],
      runs: [
        health({
          job: 'patch-notes',
          source: 'gggtracker',
          dataset: 'activity',
        }),
        health({ job: 'patch-notes', source: 'poe-forum', dataset: 'a' }),
        health({ job: 'patch-notes', source: 'poe-forum', dataset: 'b' }),
      ],
      schedules: [
        { name: 'patch-notes', key: '', cron: '17 * * * *', timezone: 'UTC' },
      ],
    })
    expect(rows).toHaveLength(3)
    expect(rows.every(row => row.nextRun === NEXT && row.scheduled)).toBe(true)
    expect(nextRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'patch-notes', cron: '17 * * * *' }),
      NOW,
    )
  })

  test('G6: a run-log key of a job no longer listed is not known and has no description', () => {
    expect(build({ runs: [health({ job: 'gone' })] })[0]).toMatchObject({
      known: false,
      description: null,
    })
  })

  test('G7: a row carries the last run, the last success, the failures and the success’s version', () => {
    const success = view({ sourceVersion: '0.4.0' })
    const failed = view({ status: 'failed', sourceVersion: '0.5.0' })
    const [row] = build({
      runs: [
        health({
          job: 'x',
          lastRun: failed,
          lastSuccess: success,
          failuresInRow: 2,
        }),
      ],
    })
    expect(row).toMatchObject({
      lastRun: failed,
      lastSuccess: success,
      failuresInRow: 2,
      versionLabel: '0.4.0',
    })
    expect(
      build({ runs: [health({ job: 'x', lastSuccess: null })] })[0]
        ?.versionLabel,
    ).toBeNull()
    expect(
      build({
        runs: [
          health({ job: 'x', lastSuccess: view({ sourceVersion: null }) }),
        ],
      })[0]?.versionLabel,
    ).toBeNull()
  })

  test('G8: a preview error stays on its row and the others keep their next run', () => {
    const rows = build({
      jobs: [job('a', '0 * * * *'), job('b', '0 * * * *')],
      schedules: [
        { name: 'a', key: '', cron: 'bad', timezone: null },
        { name: 'b', key: '', cron: '0 * * * *', timezone: null },
      ],
      nextRun: ({ cron }) =>
        cron === 'bad'
          ? { nextRun: null, scheduleError: 'Invalid characters' }
          : { nextRun: NEXT, scheduleError: null },
    })
    expect(rows[0]).toMatchObject({
      nextRun: null,
      scheduleError: 'Invalid characters',
    })
    expect(rows[1]).toMatchObject({ nextRun: NEXT, scheduleError: null })
  })

  test('G9: a schedule with another key is ignored', () => {
    expect(
      build({
        jobs: [job('noop')],
        schedules: [
          { name: 'noop', key: 'k', cron: '0 * * * *', timezone: null },
        ],
      }),
    ).toEqual([expect.objectContaining({ job: 'noop', scheduled: false })])
  })

  test('G10: rows are ordered by job, then source, then dataset, nulls first', () => {
    const rows = build({
      jobs: [job('b'), job('a')],
      runs: [
        health({ job: 'x', source: 'a', dataset: 'y' }),
        health({ job: 'x', source: 'a' }),
        health({ job: 'x' }),
      ],
    })
    expect(rows.map(row => [row.job, row.source, row.dataset])).toEqual([
      ['a', null, null],
      ['b', null, null],
      ['x', null, null],
      ['x', 'a', null],
      ['x', 'a', 'y'],
    ])
  })

  test('G11: a listed job whose runs have other keys gets no extra empty row', () => {
    const rows = build({
      jobs: [{ ...job('patch-notes'), source: 'gggtracker' }],
      runs: [health({ job: 'patch-notes', source: 'poe-forum' })],
    })
    expect(rows).toHaveLength(1)
  })
})

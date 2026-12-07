import { describe, expect, test } from 'vitest'
import { jobs } from '../index.ts'
import { leaguesJob } from './job.ts'

describe('leagues job definition', () => {
  test('runs daily at 21:05 UTC with an empty payload', () => {
    expect(leaguesJob.name).toBe('leagues')
    expect(leaguesJob.cron).toBe('5 21 * * *')
    expect(leaguesJob.data.safeParse({}).success).toBe(true)
    expect(leaguesJob.source).toBe('poe-ninja')
    expect(leaguesJob.dataset).toBe('leagues')
  })

  test('the job keeps the run log and is in the job list', () => {
    expect(leaguesJob.runLog).not.toBe(false)
    expect(jobs.get('leagues')).toBe(leaguesJob)
  })
})

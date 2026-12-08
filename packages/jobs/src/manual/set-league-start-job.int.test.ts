import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { leagues, ReferenceDataError } from '@poe2/db'
import { createTestDb, withLeaguesRollback } from '@poe2/db/testing'
import { and, eq } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { testJobContext } from '../test-context.ts'
import { setLeagueStartJob } from './set-league-start-job.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

describe('set-league-start job', () => {
  test('J5: set-league-start sets the start, clears the estimate and labels the run with the league', async () => {
    await withLeaguesRollback(db, async tx => {
      await tx.insert(leagues).values({
        name: 'Forbidden Rites',
        realm: 'poe2',
        active: true,
        startsAt: new Date('2026-09-01T00:00:00Z'),
        startsAtEstimated: true,
      })
      const ctx = testJobContext({ db: tx })
      await setLeagueStartJob.handler(
        { league: 'Forbidden Rites', startsAt: '2026-09-04T20:00:00Z' },
        ctx,
      )
      const [row] = await tx
        .select()
        .from(leagues)
        .where(
          and(eq(leagues.name, 'Forbidden Rites'), eq(leagues.realm, 'poe2')),
        )
      expect(row).toMatchObject({
        startsAt: new Date('2026-09-04T20:00:00Z'),
        startsAtEstimated: false,
      })
      const { run, events } = await ctx.closeRun()
      expect(run).toMatchObject({
        sourceVersion: 'Forbidden Rites',
        upserted: 1,
      })
      expect(events.map(event => event.message)).toContain('league start set')
    })
  })

  test('J6: an unknown league fails with its name', async () => {
    await withLeaguesRollback(db, async tx => {
      const attempt = setLeagueStartJob.handler(
        { league: 'Nowhere', startsAt: '2026-09-04' },
        testJobContext({ db: tx }),
      )
      await expect(attempt).rejects.toBeInstanceOf(ReferenceDataError)
      await expect(attempt).rejects.toThrow('unknown league "Nowhere"')
    })
  })

  test('J7: the same instant in two forms is one run key, another day is another', () => {
    const key = (startsAt: string) =>
      setLeagueStartJob.runKey?.({ league: 'Rites', startsAt })
    expect(key('2026-12-11')).toBe(key('2026-12-11T00:00:00Z'))
    expect(key('2026-12-11')).not.toBe(key('2026-12-12'))
  })

  test('J8: a league of 101 characters, empty or blank is invalid, and so is a date without a zone', () => {
    const parse = (league: string, startsAt = '2026-12-11') =>
      setLeagueStartJob.data.safeParse({ league, startsAt })
    expect(parse('x'.repeat(100)).success).toBe(true)
    expect(parse('x'.repeat(101)).success).toBe(false)
    expect(parse('').success).toBe(false)
    expect(parse('  ').success).toBe(false)
    expect(parse('Rites', '2026-12-11T19:00:00').success).toBe(false)
  })
})

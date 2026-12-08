import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { gameVersions, ReferenceDataError } from '@poe2/db'
import { createTestDb, withGameVersionsRollback } from '@poe2/db/testing'
import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, test, vi } from 'vitest'
import { testJobContext } from '../test-context.ts'
import { setGameVersionJob } from './set-game-version-job.ts'

vi.setConfig({ testTimeout: 30_000 })

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

afterAll(async () => {
  await handle.close()
})

const run = (
  tx: typeof db,
  data: { label: string; releasedAt: string },
  ctx = testJobContext({ db: tx }),
) => ({ result: setGameVersionJob.handler(data, ctx), ctx })

async function versionRow(tx: typeof db, version: string) {
  const [row] = await tx
    .select()
    .from(gameVersions)
    .where(eq(gameVersions.version, version))
  return row
}

describe('set-game-version job', () => {
  test('J1: a queued set-game-version confirms the release date and labels the run', async () => {
    await withGameVersionsRollback(db, async tx => {
      await tx.insert(gameVersions).values({
        version: '0.5.0',
        releasedAt: new Date('2026-12-10T00:00:00Z'),
        releasedAtEstimated: true,
      })
      const { result, ctx } = run(tx, {
        label: '0.5.0',
        releasedAt: '2026-12-11',
      })
      expect(await result).toEqual({ outcome: 'confirmed' })
      expect(await versionRow(tx, '0.5.0')).toMatchObject({
        releasedAt: new Date('2026-12-11T00:00:00Z'),
        releasedAtEstimated: false,
      })
      const { run: stored, events } = await ctx.closeRun()
      expect(stored).toMatchObject({
        sourceVersion: '0.5.0',
        upserted: 1,
        skipped: 0,
        status: 'succeeded',
      })
      expect(events.map(event => event.message)).toContain('game version set')
    })
  })

  test('J2: the same date again is unchanged and counted as skipped', async () => {
    await withGameVersionsRollback(db, async tx => {
      await run(tx, { label: '0.5.0', releasedAt: '2026-12-11' }).result
      const { result, ctx } = run(tx, {
        label: '0.5.0',
        releasedAt: '2026-12-11T00:00:00Z',
      })
      expect(await result).toEqual({ outcome: 'unchanged' })
      const { run: stored } = await ctx.closeRun()
      expect(stored).toMatchObject({ skipped: 1, upserted: 0 })
    })
  })

  test('J3: a label that is not a release fails with ReferenceDataError, and the job does not retry', async () => {
    await withGameVersionsRollback(db, async tx => {
      const result = run(tx, {
        label: '0.5.3 Restart',
        releasedAt: '2026-12-11',
      }).result
      await expect(result).rejects.toBeInstanceOf(ReferenceDataError)
      await expect(result).rejects.toThrow(/"0\.5\.3 Restart" is a \w+$/)
    })
    expect(setGameVersionJob.retry).toEqual({ retryLimit: 0 })
  })

  test('J4: a confirmed neighbour in the way fails with the version message', async () => {
    await withGameVersionsRollback(db, async tx => {
      await run(tx, { label: '1.0.0', releasedAt: '2026-12-11' }).result
      await expect(
        run(tx, { label: '0.5.5', releasedAt: '2026-12-12' }).result,
      ).rejects.toThrow(/0\.5\.5.*1\.0\.0/)
    })
  })

  test('J7: the same instant in two forms is one run key, another day is another', () => {
    const key = (releasedAt: string) =>
      setGameVersionJob.runKey?.({ label: '0.5.0', releasedAt })
    expect(key('2026-12-11')).toBe(key('2026-12-11T00:00:00Z'))
    expect(key('2026-12-11')).not.toBe(key('2026-12-12'))
  })

  test('J8: a label of 101 characters, empty or blank is invalid; 100 quotes still key to 64 hex', () => {
    const parse = (label: string) =>
      setGameVersionJob.data.safeParse({ label, releasedAt: '2026-12-11' })
    expect(parse('x'.repeat(101)).success).toBe(false)
    expect(parse('').success).toBe(false)
    expect(parse('  ').success).toBe(false)
    const quotes = '"'.repeat(100)
    expect(parse(quotes).success).toBe(true)
    expect(
      setGameVersionJob.runKey?.({ label: quotes, releasedAt: '2026-12-11' }),
    ).toMatch(/^[0-9a-f]{64}$/)
  })
})

import { runHealth, syncLeagues, type Db } from '@poe2/db'
import {
  errorText,
  poeNinja,
  SourceRefusedError,
  trade2,
  type SourceResult,
} from '@poe2/sources'
import { z } from 'zod'
import { defineJob, type JobContext } from '../define.ts'
import { mergeListed } from './merge.ts'

export const LEAGUES_JOB = 'leagues'

const JSON_TYPE = { contentType: 'application/json' }

type Trade2Leagues = z.output<typeof trade2.endpoints.leagues.response>

export type LeagueSyncSummary = {
  firstRun: boolean
  inserted: number
  deactivated: number
  unlinked: number
  written: number
  trade2: boolean
}

async function hasSucceeded(db: Db): Promise<boolean> {
  const health = await runHealth(db, { now: new Date(), job: LEAGUES_JOB })
  return health.some(entry => entry.lastSuccess !== null)
}

async function readTrade2(
  ctx: JobContext,
): Promise<SourceResult<Trade2Leagues> | null> {
  let result: SourceResult<Trade2Leagues>
  try {
    result = await ctx.sources.fetch(trade2, 'leagues', {})
  } catch (error) {
    if (error instanceof SourceRefusedError) {
      await ctx.run.event('info', 'trade2', 'trade2 skipped: hosted process')
    } else {
      await ctx.run.event('warn', 'trade2', 'trade2 not read', {
        error: errorText(error),
      })
    }
    return null
  }
  await ctx.rawStore.put(trade2.name, 'leagues', null, result.body, JSON_TYPE)
  return result
}

export async function runLeagueSync(
  ctx: JobContext,
): Promise<LeagueSyncSummary> {
  const firstRun = !(await hasSucceeded(ctx.db))
  const ninja = await ctx.sources.fetch(poeNinja, 'leagues', {})
  ctx.run.setRawHash(
    await ctx.rawStore.put(
      poeNinja.name,
      'leagues',
      null,
      ninja.body,
      JSON_TYPE,
    ),
  )
  const listedByTrade2 = await readTrade2(ctx)
  const listed = mergeListed({
    ninja: ninja.data,
    ninjaAt: ninja.fetchedAt,
    trade2: listedByTrade2?.data.result ?? null,
    trade2At: listedByTrade2?.fetchedAt ?? ninja.fetchedAt,
  })
  if (ctx.signal.aborted) {
    throw new Error('the leagues run was stopped', {
      cause: ctx.signal.reason,
    })
  }
  const result = await syncLeagues(ctx.db, { listed, firstRun })

  if (firstRun) {
    await ctx.run.event(
      'info',
      'first-run',
      'first run: listed leagues get no estimated start',
    )
  }
  for (const league of result.inserted) {
    await ctx.run.event('info', 'insert', `league ${league.name} added`, {
      name: league.name,
      startsAt: league.startsAt?.toISOString() ?? null,
      estimated: league.startsAt !== null,
    })
  }
  if (result.deactivated.length > 0) {
    await ctx.run.event('info', 'deactivate', 'leagues marked inactive', {
      names: result.deactivated,
    })
  }
  for (const name of result.unlinked) {
    await ctx.run.event(
      'warn',
      'version',
      `league ${name} starts before every known game version`,
      { name },
    )
  }
  ctx.run.count({
    fetched: ninja.data.length + (listedByTrade2?.data.result.length ?? 0),
    upserted: result.written,
  })
  return {
    firstRun,
    inserted: result.inserted.length,
    deactivated: result.deactivated.length,
    unlinked: result.unlinked.length,
    written: result.written,
    trade2: listedByTrade2 !== null,
  }
}

export const leaguesJob = defineJob({
  name: LEAGUES_JOB,
  description:
    "Reads poe.ninja's PoE2 league list (and trade2's when run locally), and keeps the leagues table, their estimated start dates and game versions in step.",
  data: z.object({}),
  cron: '5 21 * * *',
  source: poeNinja.name,
  dataset: 'leagues',
  handler: (_data, ctx) => runLeagueSync(ctx),
})

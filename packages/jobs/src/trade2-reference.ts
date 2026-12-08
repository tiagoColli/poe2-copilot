import {
  findGameVersion,
  importCurrent,
  newestGameVersion,
  type ImportRow,
  type RefTable,
} from '@poe2/db'
import {
  trade2Data,
  trade2DataDatasets,
  type Trade2DataDataset,
} from '@poe2/sources'
import { z } from 'zod'
import {
  failureFor,
  lastSuccessHashes,
  type DatasetFailure,
} from './dataset-runs.ts'
import { defineJob, type JobContext } from './define.ts'
import type { ChildRunLog } from './run-log.ts'
import { runStatBridge, STAT_BRIDGE_DATASET } from './stat-bridge-run.ts'
import { trade2Rows, trade2Tables, type Trade2Rows } from './trade2-rows.ts'

export const TRADE2_REFERENCE = 'trade2-reference'

type Outcome = 'imported' | 'no change'

async function resolveVersion(
  ctx: JobContext,
  requested: string | undefined,
): Promise<string> {
  const row =
    requested === undefined
      ? await newestGameVersion(ctx.db)
      : await findGameVersion(ctx.db, requested)
  return row.version
}

async function importDataset(
  ctx: JobContext,
  child: ChildRunLog,
  dataset: Trade2DataDataset,
  version: string,
  lastHash: string | undefined,
): Promise<Outcome> {
  const raw = await ctx.sources.fetchRaw(trade2Data, dataset, {})
  const hash = await ctx.rawStore.put(
    trade2Data.name,
    dataset,
    version,
    raw.body,
    { contentType: raw.contentType ?? 'application/json' },
  )
  child.setRawHash(hash)
  child.setLabel(version)
  if (hash === lastHash) {
    await child.event('info', 'import', 'no change', { rawHash: hash })
    return 'no change'
  }
  const { data } = ctx.sources.parse(trade2Data, dataset, raw)
  const transform = trade2Rows[dataset] as (
    parsed: unknown,
  ) => Trade2Rows<ImportRow<RefTable>>
  const { rows, skipped, warnings } = transform(data)
  for (const warning of warnings) {
    await child.event('warn', 'transform', warning)
  }
  const table: RefTable = trade2Tables[dataset]
  const { upserted, deleted } = await importCurrent(ctx.db, table, rows)
  const counts = { fetched: rows.length + skipped, upserted, deleted, skipped }
  child.count(counts)
  await child.event(
    'info',
    'import',
    `${dataset}: ${String(upserted)} upserted, ${String(deleted)} deleted, ${String(skipped)} skipped`,
    counts,
  )
  return 'imported'
}

async function importAll(
  data: { gameVersion?: string | undefined },
  ctx: JobContext,
) {
  let version: string
  try {
    version = await resolveVersion(ctx, data.gameVersion)
  } catch (error) {
    throw failureFor(TRADE2_REFERENCE, [{ dataset: 'game-version', error }])
  }
  ctx.run.setLabel(version)
  const lastHash = await lastSuccessHashes(ctx, {
    job: TRADE2_REFERENCE,
    source: trade2Data.name,
  })
  const datasets: Partial<Record<Trade2DataDataset, Outcome>> = {}
  const failures: DatasetFailure[] = []
  for (const dataset of trade2DataDatasets) {
    ctx.signal.throwIfAborted()
    try {
      datasets[dataset] = await ctx.run.dataset(dataset, child =>
        importDataset(ctx, child, dataset, version, lastHash.get(dataset)),
      )
    } catch (error) {
      failures.push({ dataset, error })
    }
  }
  ctx.signal.throwIfAborted()
  try {
    await runStatBridge(ctx, version)
  } catch (error) {
    failures.push({ dataset: STAT_BRIDGE_DATASET, error })
  }
  if (failures.length > 0) throw failureFor(TRADE2_REFERENCE, failures)
  return { gameVersion: version, datasets }
}

/**
 * Imports the trade site's static data (stats, items, static, filters) into
 * the `ref_trade_*` tables, one child run per dataset. The game version is
 * only the label the run and its raw files carry: the given one, which may be
 * a version announced but not live yet, or the newest stored. A body equal to
 * the last successful run's is left alone; a dataset that fails leaves its
 * table as it was and the others still import. The stat bridge is rebuilt
 * after the datasets, in its own child run.
 */
export const trade2Reference = defineJob({
  name: TRADE2_REFERENCE,
  description:
    "Import the trade site's static data into the reference tables, labelled with a game version",
  data: z.object({ gameVersion: z.string().min(1).max(50).optional() }),
  cron: '0 7 * * *',
  source: trade2Data.name,
  handler: importAll,
})

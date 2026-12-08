import { findRepoeLabel } from '@poe2/core'
import {
  ensureGameVersion,
  importCurrent,
  ReferenceDataError,
  type RefTable,
} from '@poe2/db'
import { repoe, repoeDatasets, type RepoeDataset } from '@poe2/sources'
import { z } from 'zod'
import {
  failureFor as failureForJob,
  isFinalFailure,
  lastSuccessHashes,
  type DatasetFailure,
} from './dataset-runs.ts'
import { defineJob, type JobContext } from './define.ts'
import { refreshTree } from './refresh-tree.ts'
import type { ChildRunLog } from './run-log.ts'
import { repoeRows, repoeTables, type RepoeRows } from './repoe-rows.ts'
import { runStatBridge, STAT_BRIDGE_DATASET } from './stat-bridge-run.ts'

export const REFRESH_REFERENCE = 'refresh-reference'

const TREE_SINGLETON_SECONDS = 3600

export { isFinalFailure, type DatasetFailure }

/** The error the job ends with: final only when every failure is. */
export function failureFor(failures: readonly DatasetFailure[]): Error {
  return failureForJob(REFRESH_REFERENCE, failures)
}

async function readIndex(ctx: JobContext, child: ChildRunLog): Promise<string> {
  const raw = await ctx.sources.fetchRaw(repoe, 'index', {})
  const found = findRepoeLabel(raw.body.toString('utf8'))
  const hash = await ctx.rawStore.put(
    repoe.name,
    'index',
    found.ok ? found.label : null,
    raw.body,
    { contentType: raw.contentType ?? 'text/html' },
  )
  child.setRawHash(hash)
  child.count({ fetched: 1 })
  if (!found.ok) throw new ReferenceDataError(`repoe index: ${found.reason}`)
  child.setLabel(found.label)
  const version = await ensureGameVersion(ctx.db, found.label, {
    releasedAt: raw.lastModified ?? raw.fetchedAt,
    estimated: true,
    log: ctx.logger,
  })
  await child.event(
    'info',
    'version',
    `game version ${version.gameVersion.version} ${version.outcome}`,
    {
      label: found.label,
      version: version.gameVersion.version,
      outcome: version.outcome,
      releasedAt: version.gameVersion.releasedAt.toISOString(),
    },
  )
  return found.label
}

async function importDataset(
  ctx: JobContext,
  child: ChildRunLog,
  dataset: RepoeDataset,
  label: string,
  lastHash: string | undefined,
): Promise<void> {
  const raw = await ctx.sources.fetchRaw(repoe, dataset, {})
  const hash = await ctx.rawStore.put(repoe.name, dataset, label, raw.body, {
    contentType: raw.contentType ?? 'application/json',
  })
  child.setRawHash(hash)
  child.setLabel(label)
  if (hash === lastHash) {
    await child.event('info', 'import', 'no change', { rawHash: hash })
    return
  }
  const { data } = ctx.sources.parse(repoe, dataset, raw)
  const transform = repoeRows[dataset] as (
    parsed: unknown,
  ) => RepoeRows<RefTable>
  const { rows, skipped, warnings } = transform(data)
  for (const warning of warnings) {
    await child.event('warn', 'transform', warning)
  }
  const table: RefTable = repoeTables[dataset]
  const { upserted, deleted } = await importCurrent(ctx.db, table, rows)
  const counts = { fetched: rows.length + skipped, upserted, deleted, skipped }
  child.count(counts)
  await child.event(
    'info',
    'import',
    `${dataset}: ${String(upserted)} upserted, ${String(deleted)} deleted, ${String(skipped)} skipped`,
    counts,
  )
}

async function sendTree(ctx: JobContext): Promise<void> {
  try {
    const id = await ctx.send(
      refreshTree,
      {},
      {
        run: { trigger: 'cron', by: REFRESH_REFERENCE },
        singletonKey: refreshTree.name,
        singletonSeconds: TREE_SINGLETON_SECONDS,
      },
    )
    if (id === null) {
      await ctx.run.event('info', 'tree', 'refresh-tree already queued')
    } else {
      await ctx.run.event('info', 'tree', 'refresh-tree sent', { jobId: id })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await ctx.run.event('warn', 'tree', `refresh-tree not sent: ${message}`)
  }
}

async function refresh(ctx: JobContext): Promise<void> {
  await sendTree(ctx)
  const lastHash = await lastSuccessHashes(ctx, {
    job: REFRESH_REFERENCE,
    source: repoe.name,
  })
  let label: string
  try {
    label = await ctx.run.dataset('index', child => readIndex(ctx, child))
  } catch (error) {
    throw failureFor([{ dataset: 'index', error }])
  }
  ctx.run.setLabel(label)
  const failures: DatasetFailure[] = []
  for (const dataset of repoeDatasets) {
    ctx.signal.throwIfAborted()
    try {
      await ctx.run.dataset(dataset, child =>
        importDataset(ctx, child, dataset, label, lastHash.get(dataset)),
      )
    } catch (error) {
      failures.push({ dataset, error })
    }
  }
  ctx.signal.throwIfAborted()
  try {
    await runStatBridge(ctx, label)
  } catch (error) {
    failures.push({ dataset: STAT_BRIDGE_DATASET, error })
  }
  if (failures.length > 0) throw failureFor(failures)
}

/**
 * Imports the RePoE PoE2 export into the `ref_*` tables, one child run per
 * dataset. A dataset whose file is the one the last successful import read
 * is left alone; a dataset that fails leaves its table as it was and the
 * others still import. The stat bridge is rebuilt after the datasets, in
 * its own child run.
 */
export const refreshReference = defineJob({
  name: REFRESH_REFERENCE,
  description: 'Import the RePoE PoE2 export into the reference tables',
  data: z.object({}),
  cron: '0 6 * * *',
  source: repoe.name,
  handler: (_data, ctx) => refresh(ctx),
})

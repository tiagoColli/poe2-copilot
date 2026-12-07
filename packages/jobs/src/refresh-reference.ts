import { findRepoeLabel, GameVersionLabelError } from '@poe2/core'
import {
  ensureGameVersion,
  importCurrent,
  ReferenceDataError,
  runHealth,
  type RefTable,
} from '@poe2/db'
import {
  repoe,
  repoeDatasets,
  SourceSchemaError,
  type RepoeDataset,
} from '@poe2/sources'
import { z } from 'zod'
import { defineJob, FinalJobError, type JobContext } from './define.ts'
import type { ChildRunLog } from './run-log.ts'
import { repoeRows, repoeTables, type RepoeRows } from './repoe-rows.ts'

export const REFRESH_REFERENCE = 'refresh-reference'

export type DatasetFailure = { dataset: string; error: unknown }

/**
 * A failure a retry cannot fix: data that no longer matches its schema, a
 * label no rule reads, or input refused before the database. A
 * `ReferenceDataError` with a `cause` comes from a database step and may
 * pass on a retry.
 */
export function isFinalFailure(error: unknown): boolean {
  if (error instanceof SourceSchemaError) return true
  if (error instanceof GameVersionLabelError) return true
  return error instanceof ReferenceDataError && error.cause === undefined
}

/** The error the job ends with: final only when every failure is. */
export function failureFor(failures: readonly DatasetFailure[]): Error {
  const message = `${REFRESH_REFERENCE} failed for ${failures.map(failure => failure.dataset).join(', ')}`
  const cause = failures[0]?.error
  return failures.every(failure => isFinalFailure(failure.error))
    ? new FinalJobError(message, { cause })
    : new Error(message, { cause })
}

async function lastSuccessHashes(
  ctx: JobContext,
): Promise<Map<string, string>> {
  const health = await runHealth(ctx.db, {
    now: new Date(),
    job: REFRESH_REFERENCE,
    source: repoe.name,
  })
  const hashes = new Map<string, string>()
  for (const { dataset, lastSuccess } of health) {
    if (dataset !== null && lastSuccess?.rawHash != null) {
      hashes.set(dataset, lastSuccess.rawHash)
    }
  }
  return hashes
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

async function refresh(ctx: JobContext): Promise<void> {
  const lastHash = await lastSuccessHashes(ctx)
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
  if (failures.length > 0) throw failureFor(failures)
}

/**
 * Imports the RePoE PoE2 export into the `ref_*` tables, one child run per
 * dataset. A dataset whose file is the one the last successful import read
 * is left alone; a dataset that fails leaves its table as it was and the
 * others still import.
 */
export const refreshReference = defineJob({
  name: REFRESH_REFERENCE,
  description: 'Import the RePoE PoE2 export into the reference tables',
  data: z.object({}),
  cron: '0 6 * * *',
  source: repoe.name,
  handler: (_data, ctx) => refresh(ctx),
})

import { createRawRegistry, type RawDatasetEntry } from '@poe2/core'
import { adapters } from './adapters.ts'
import type { SourceAdapter } from './define.ts'
import { poe2scoutBackfill } from './poe2scout-backfill.ts'
import { poeNinjaBackfill } from './poe-ninja-backfill.ts'

export function adapterDatasets(
  list: readonly SourceAdapter[],
): RawDatasetEntry[] {
  return list.flatMap(adapter =>
    Object.keys(adapter.endpoints).map(kind => ({
      source: adapter.name,
      kind,
    })),
  )
}

/** Datasets a person hands over by hand, with no adapter behind them. */
export const manualDatasets: readonly RawDatasetEntry[] = [
  { source: 'manual', kind: 'patch-note' },
]

/** Every (source, kind) pair the raw store accepts. Transcripts, guide text and forum pages are never registered. */
export const rawRegistry = createRawRegistry([
  ...adapterDatasets([...adapters, poeNinjaBackfill, poe2scoutBackfill]),
  ...manualDatasets,
])

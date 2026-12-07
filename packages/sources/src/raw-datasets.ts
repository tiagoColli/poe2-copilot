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

/** Every (source, kind) pair the raw store accepts. Transcripts, guide text and forum pages are never registered. */
export const rawRegistry = createRawRegistry(
  adapterDatasets([...adapters, poeNinjaBackfill, poe2scoutBackfill]),
)

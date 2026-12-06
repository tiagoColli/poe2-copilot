import { createRawRegistry, type RawDatasetEntry } from '@poe2/core'
import type { SourceAdapter } from './define.ts'
import { poeNinja } from './poe-ninja.ts'

export function adapterDatasets(
  adapters: readonly SourceAdapter[],
): RawDatasetEntry[] {
  return adapters.flatMap(adapter =>
    Object.keys(adapter.endpoints).map(kind => ({
      source: adapter.name,
      kind,
    })),
  )
}

/** Every (source, kind) pair the raw store accepts. Transcripts, guide text and forum pages are never registered. */
export const rawRegistry = createRawRegistry(adapterDatasets([poeNinja]))

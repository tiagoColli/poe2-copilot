import {
  readVerified,
  sha256Hex,
  type RawRegistry,
  type RawStore,
} from '@poe2/core'
import { createMemoryBlobBackend } from '@poe2/core/raw-blob-testing'

type Row = {
  id: number
  hash: string
  source: string
  dataset: string
  storedAt: number
  lastPutAt: number
}

export type MemoryRawStore = RawStore & {
  rows(): readonly Row[]
  backend: ReturnType<typeof createMemoryBlobBackend>
}

/** A `RawStore` in memory, with a clock that steps 1 s per put. */
export function createMemoryRawStore(
  registry: RawRegistry,
  startMs = Date.UTC(2026, 11, 6, 12),
): MemoryRawStore {
  const backend = createMemoryBlobBackend()
  const rows: Row[] = []
  let now = startMs
  let nextId = 1
  const last = (source: string, dataset: string) =>
    rows
      .filter(row => row.source === source && row.dataset === dataset)
      .sort((a, b) => b.lastPutAt - a.lastPutAt || b.id - a.id)[0]

  return {
    backend,
    rows: () => rows.map(row => ({ ...row })),
    async put(source, dataset, _label, bytes) {
      registry.check(source, dataset)
      const hash = sha256Hex(bytes)
      await backend.put(hash, bytes)
      now += 1000
      const row = rows.find(
        each =>
          each.hash === hash &&
          each.source === source &&
          each.dataset === dataset,
      )
      if (row === undefined) {
        rows.push({
          id: nextId++,
          hash,
          source,
          dataset,
          storedAt: now,
          lastPutAt: now,
        })
      } else {
        row.lastPutAt = now
      }
      return hash
    },
    get: hash => readVerified(backend, hash),
    sameAsLast(source, dataset, hash) {
      return Promise.resolve(last(source, dataset)?.hash === hash)
    },
    latest(source, dataset) {
      const row = last(source, dataset)
      return Promise.resolve(
        row === undefined
          ? undefined
          : { hash: row.hash, storedAt: new Date(row.storedAt) },
      )
    },
  }
}

import { RawDatasetRefusedError } from './errors.ts'

export type RawDatasetEntry = { readonly source: string; readonly kind: string }

export type RawRegistry = {
  readonly entries: readonly RawDatasetEntry[]
  /** Throws `RawDatasetRefusedError` for an unregistered (source, kind) pair. */
  check(source: string, dataset: string): void
}

const MAX_DATASET_LENGTH = 512
const CONTROL = /\p{Cc}/u

export function datasetKind(dataset: string): string {
  if (dataset === '') throw new Error('raw store: dataset is empty')
  if (dataset.length > MAX_DATASET_LENGTH) {
    throw new Error(
      `raw store: dataset is longer than ${String(MAX_DATASET_LENGTH)} characters`,
    )
  }
  if (CONTROL.test(dataset)) {
    throw new Error('raw store: dataset has a control character')
  }
  const kind = dataset.split(':', 1)[0] ?? ''
  if (kind === '') throw new Error('raw store: dataset has an empty kind')
  return kind
}

const pairKey = (source: string, kind: string) => `${source}\u0000${kind}`

export function createRawRegistry(
  entries: readonly RawDatasetEntry[],
): RawRegistry {
  const keys = new Set<string>()
  const unique: RawDatasetEntry[] = []
  for (const { source, kind } of entries) {
    const id = pairKey(source, kind)
    if (keys.has(id)) continue
    keys.add(id)
    unique.push(Object.freeze({ source, kind }))
  }
  return {
    entries: Object.freeze(unique),
    check(source, dataset) {
      const kind = datasetKind(dataset)
      if (!keys.has(pairKey(source, kind))) {
        throw new RawDatasetRefusedError(source, kind)
      }
    },
  }
}

export type RawPutOptions = { contentType: string }

export type RawLatest = { hash: string; storedAt: Date }

export type RawStore = {
  /** Returns the SHA-256 hex hash of `bytes`. */
  put(
    source: string,
    dataset: string,
    label: string | null,
    bytes: Uint8Array,
    options: RawPutOptions,
  ): Promise<string>
  get(hash: string): Promise<Buffer>
  /** Whether `hash` is the hash of the last put for (source, dataset). */
  sameAsLast(source: string, dataset: string, hash: string): Promise<boolean>
  /** The last put for (source, dataset), in the order `sameAsLast` uses. */
  latest(source: string, dataset: string): Promise<RawLatest | undefined>
}

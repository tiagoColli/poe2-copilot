export type StoredCompaction = {
  summary: string | null
  boundaryId: string | null
}

/** The index of the boundary message on the path, or undefined when there is none or it is off the path. */
export function boundaryOnPath(
  path: readonly { id: string }[],
  boundaryId: string | null | undefined,
): number | undefined {
  if (boundaryId === null || boundaryId === undefined) return undefined
  const index = path.findIndex(message => message.id === boundaryId)
  return index === -1 ? undefined : index
}

/**
 * What a summary has to cover: the stored summary and the messages after its
 * boundary, or the whole path when the boundary is gone (an edit moved the
 * path away from it) or nothing was stored.
 */
export function summaryMessages<T extends { id: string }>(
  path: readonly T[],
  compaction: StoredCompaction | undefined,
): { summary: string | undefined; messages: T[] } {
  const at = boundaryOnPath(path, compaction?.boundaryId)
  if (at === undefined || compaction?.summary == null) {
    return { summary: undefined, messages: [...path] }
  }
  return { summary: compaction.summary, messages: path.slice(at + 1) }
}

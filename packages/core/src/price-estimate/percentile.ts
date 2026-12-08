/** The element at rank ceil(p × n), 1-based, of an ascending list. */
export function nearestRank(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    throw new RangeError('nearestRank needs at least one value')
  }
  const rank = Math.min(
    sorted.length,
    Math.max(1, Math.ceil(p * sorted.length)),
  )
  return sorted[rank - 1] ?? Number.NaN
}

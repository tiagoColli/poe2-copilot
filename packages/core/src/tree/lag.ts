import { compareGameVersions } from '../game-version.ts'

export type TreeLag = { newestKnown: string | null; behind: boolean }

export function treeLag(
  version: string,
  knownVersions: readonly string[],
): TreeLag {
  const [newestKnown = null] = knownVersions.toSorted((a, b) =>
    compareGameVersions(b, a),
  )
  return {
    newestKnown,
    behind:
      newestKnown !== null && compareGameVersions(newestKnown, version) > 0,
  }
}

export function treeLagMessage(tag: string, newestKnown: string): string {
  return `tree data is from ${tag}; newest known ${newestKnown}`
}

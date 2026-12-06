export type GameVersionKind = 'release' | 'letter' | 'build' | 'hotfix'

export type ParsedGameVersion = {
  version: string
  label: string
  kind: GameVersionKind
}

export class GameVersionLabelError extends Error {
  override name = 'GameVersionLabelError'

  constructor(label: string, reason: string) {
    super(`game version label "${label}": ${reason}`)
  }
}

const versionToken =
  /(?<![\d.])v?(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?([a-z])?(?![\d.])/gi

const hotfixWord = /\bhotfix\b/i

export function parseGameVersion(label: string): ParsedGameVersion {
  const trimmed = label.trim()
  const [token, ...others] = trimmed.matchAll(versionToken)
  if (token === undefined) {
    throw new GameVersionLabelError(trimmed, 'no version number')
  }
  if (others.length > 0) {
    throw new GameVersionLabelError(trimmed, 'more than one version number')
  }
  const [, major, minor, patch, build, letter] = token
  if (build !== undefined && letter !== undefined) {
    throw new GameVersionLabelError(
      trimmed,
      'a fourth number and a letter together',
    )
  }
  const version = [major, minor, patch ?? '0'].map(Number).join('.')
  const kind: GameVersionKind = hotfixWord.test(trimmed)
    ? 'hotfix'
    : build !== undefined
      ? 'build'
      : letter !== undefined
        ? 'letter'
        : 'release'
  return { version, label: trimmed, kind }
}

export function compareGameVersions(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return Math.sign(diff)
  }
  return 0
}

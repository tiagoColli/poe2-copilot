import {
  compareGameVersions,
  parseGameVersion,
  type ParsedGameVersion,
} from '../game-version.ts'

export type SkippedTreeTag = { name: string; reason: string }

export type TreeTagResult =
  | { ok: true; tag: string; version: string; skipped: SkippedTreeTag[] }
  | { ok: false; reason: string }

type Candidate = { name: string; parsed: ParsedGameVersion }

const plainVersionTag = /^v?\d+(?:\.\d+){1,3}[a-z]?$/i

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    compareGameVersions(a.parsed.version, b.parsed.version) ||
    (a.parsed.build ?? 0) - (b.parsed.build ?? 0) ||
    (a.parsed.letter ?? '').localeCompare(b.parsed.letter ?? '') ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

function readCandidate(name: string): Candidate | SkippedTreeTag {
  try {
    const parsed = parseGameVersion(name)
    if (parsed.kind === 'maintenance') {
      return { name, reason: 'maintenance label' }
    }
    if (!plainVersionTag.test(name.trim())) {
      return { name, reason: 'not a plain version tag' }
    }
    return { name, parsed }
  } catch (error) {
    return {
      name,
      reason: error instanceof Error ? error.message : 'unreadable',
    }
  }
}

function isCandidate(read: Candidate | SkippedTreeTag): read is Candidate {
  return 'parsed' in read
}

export function pickTreeTag(names: readonly string[]): TreeTagResult {
  if (names.length === 0) return { ok: false, reason: 'no tags' }
  const reads = names.map(readCandidate)
  const candidates = reads.filter(isCandidate)
  const skipped = reads.filter(
    (read): read is SkippedTreeTag => !isCandidate(read),
  )
  const [newest] = candidates.toSorted((a, b) => compareCandidates(b, a))
  if (newest === undefined) {
    return {
      ok: false,
      reason: `no version tag among: ${names.join(', ')}`,
    }
  }
  return {
    ok: true,
    tag: newest.name,
    version: newest.parsed.version,
    skipped,
  }
}

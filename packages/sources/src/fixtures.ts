import { join } from 'node:path'
import type { z } from 'zod'
import type { SourceAdapter, SourceEndpoints } from './define.ts'
import { poeNinja } from './poe-ninja.ts'

export type RecordEntry = {
  adapter: SourceAdapter
  endpoint: string
  params: unknown
  /** Relative to the fixtures folder, always written with `/`. */
  file: string
}

export function recordEntry<
  N extends string,
  E extends SourceEndpoints,
  K extends keyof E & string,
>(
  adapter: SourceAdapter<N, E>,
  endpoint: K,
  params: z.input<E[K]['params']>,
  file: string,
): RecordEntry {
  return { adapter, endpoint, params, file }
}

export const fixturesDir = join(import.meta.dirname, '..', 'fixtures')

export function fixturePath(file: string, dir: string = fixturesDir): string {
  return join(dir, ...file.split('/'))
}

const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/** Why a record entry's file is refused, or undefined when it may be used. */
export function recordFileProblem(file: string): string | undefined {
  const usable =
    file.endsWith('.json') &&
    file
      .split('/')
      .every(part => SEGMENT.test(part) && !WINDOWS_DEVICE.test(part))
  return usable
    ? undefined
    : `record entry file must be a relative .json path with / separators: ${file}`
}

export const recordList: readonly RecordEntry[] = [
  recordEntry(poeNinja, 'leagues', {}, 'poe-ninja/leagues.json'),
]

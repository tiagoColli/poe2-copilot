import { isAbsolute, resolve } from 'node:path'
import { ConfigError } from '../config.ts'
import { findRepoRoot } from '../env-file.ts'

export type RawStoreRootOptions = { repoRoot: string | undefined }

export function resolveRawStoreRoot(
  path: string,
  { repoRoot }: RawStoreRootOptions = { repoRoot: findRepoRoot() },
): string {
  if (path.startsWith('~')) {
    throw new ConfigError(
      `RAW_STORE_PATH: "~" is not expanded, give the full path: ${path}`,
    )
  }
  if (isAbsolute(path)) return path
  if (repoRoot === undefined) {
    throw new ConfigError('RAW_STORE_PATH must be absolute outside the repo')
  }
  return resolve(repoRoot, path)
}

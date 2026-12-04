import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { findRepoRoot } from './env-file.ts'

export function appVersion(
  root: string | null = findRepoRoot() ?? null,
): string {
  if (root === null) return '0.0.0'
  const pkg = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as unknown
  const version =
    typeof pkg === 'object' && pkg !== null && 'version' in pkg
      ? pkg.version
      : undefined
  if (typeof version !== 'string' || version === '') {
    throw new Error(`appVersion: no version in ${join(root, 'package.json')}`)
  }
  return version
}

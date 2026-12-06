import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, test } from 'vitest'
import { ConfigError } from '../config.ts'
import { findRepoRoot } from '../env-file.ts'
import { resolveRawStoreRoot } from './root.ts'

const REPO = { repoRoot: resolve('/repo') }
const AT = REPO.repoRoot

describe('resolveRawStoreRoot', () => {
  test('a relative path resolves against the repo root', () => {
    expect(resolveRawStoreRoot('data/raw', REPO)).toBe(join(AT, 'data', 'raw'))
  })

  test('an absolute path is kept', () => {
    const absolute = resolve('/srv/raw')
    expect(resolveRawStoreRoot(absolute, REPO)).toBe(absolute)
  })

  test('a path leaving the repo is allowed', () => {
    expect(resolveRawStoreRoot('../raw', REPO)).toBe(resolve(AT, '../raw'))
  })

  test('a relative path without a repo root is a ConfigError', () => {
    expect(() =>
      resolveRawStoreRoot('data/raw', { repoRoot: undefined }),
    ).toThrow(
      new ConfigError('RAW_STORE_PATH must be absolute outside the repo'),
    )
  })

  test.each(['~/raw', '~'])('%s is a ConfigError', path => {
    expect(() => resolveRawStoreRoot(path, REPO)).toThrow(ConfigError)
  })

  test('a relative RAW_STORE_PATH resolves against the repo root when the process starts in packages/core', () => {
    const repo = findRepoRoot()
    if (repo === undefined) throw new Error('repo root not found')
    const url = (file: string) =>
      pathToFileURL(join(import.meta.dirname, file)).href
    const script = [
      `import { parseConfig, rawStoreConfigSchema } from '${url('../config.ts')}'`,
      `import { resolveRawStoreRoot } from '${url('root.ts')}'`,
      'const { RAW_STORE_PATH } = parseConfig(rawStoreConfigSchema, process.env)',
      'process.stdout.write(resolveRawStoreRoot(RAW_STORE_PATH))',
    ].join('\n')
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: join(repo, 'packages', 'core'),
        env: { PATH: process.env.PATH ?? '' },
        encoding: 'utf8',
        timeout: 20_000,
      },
    )
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(join(repo, 'data', 'raw'))
  })
})

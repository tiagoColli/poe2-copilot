import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { findRepoRoot } from './env-file.ts'
import { appVersion } from './version.ts'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'poe2-version-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('appVersion', () => {
  test('reads the version from the root package.json', () => {
    const root = findRepoRoot()
    if (root === undefined) throw new Error('repo root not found')
    const pkg = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    ) as { version: string }
    expect(appVersion()).toBe(pkg.version)
    expect(appVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })

  test('reads the version from a given root', () => {
    writeFileSync(join(dir, 'package.json'), '{"version":"9.8.7"}')
    expect(appVersion(dir)).toBe('9.8.7')
  })

  test('throws when the root has no version', () => {
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')
    expect(() => appVersion(dir)).toThrow(/no version/)
  })

  test('falls back to 0.0.0 when there is no repo root', () => {
    expect(appVersion(null)).toBe('0.0.0')
  })

  test('throws when the root has no package.json', () => {
    expect(() => appVersion(dir)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    )
  })
})

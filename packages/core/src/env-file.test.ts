import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { ConfigError, loadConfig } from './config.ts'
import { findRepoRoot, loadEnvFile } from './env-file.ts'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-env-')))
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: []\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('findRepoRoot', () => {
  test('walks up to the folder holding pnpm-workspace.yaml', () => {
    const deep = join(root, 'a', 'b')
    mkdirSync(deep, { recursive: true })
    expect(findRepoRoot(deep)).toBe(root)
  })

  test.skipIf(findRepoRoot(tmpdir()) !== undefined)(
    'returns undefined when no folder above holds pnpm-workspace.yaml',
    () => {
      const bare = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-bare-')))
      try {
        expect(findRepoRoot(bare)).toBeUndefined()
      } finally {
        rmSync(bare, { recursive: true, force: true })
      }
    },
  )
})

describe('loadEnvFile', () => {
  test('loads .env from the repo root, not the cwd', () => {
    writeFileSync(join(root, '.env'), 'FOO=file\n')
    const env: Record<string, string | undefined> = {}
    expect(loadEnvFile(env, root)).toBe(join(root, '.env'))
    expect(env.FOO).toBe('file')
  })

  test('real env vars win over .env', () => {
    writeFileSync(join(root, '.env'), 'FOO=file\nBAR=file\n')
    const env: Record<string, string | undefined> = { FOO: 'env' }
    expect(loadEnvFile(env, root)).toBe(join(root, '.env'))
    expect(env).toEqual({ FOO: 'env', BAR: 'file' })
  })

  test('strips CRLF line endings', () => {
    writeFileSync(join(root, '.env'), 'BAR=crlf\r\nBAZ=two\r\n')
    const env: Record<string, string | undefined> = {}
    loadEnvFile(env, root)
    expect(env).toEqual({ BAR: 'crlf', BAZ: 'two' })
  })

  test('returns undefined and leaves env unchanged without a .env', () => {
    const env: Record<string, string | undefined> = { FOO: 'env' }
    expect(loadEnvFile(env, root)).toBeUndefined()
    expect(env).toEqual({ FOO: 'env' })
  })

  test('loads nothing without a repo root or ENV_FILE', () => {
    const env: Record<string, string | undefined> = {}
    expect(loadEnvFile(env, undefined)).toBeUndefined()
    expect(env).toEqual({})
  })

  test('ENV_FILE overrides the path', () => {
    writeFileSync(join(root, '.env'), 'FOO=default\n')
    writeFileSync(join(root, 'custom.env'), 'FOO=custom\n')
    const env: Record<string, string | undefined> = { ENV_FILE: 'custom.env' }
    expect(loadEnvFile(env, root)).toBe(join(root, 'custom.env'))
    expect(env.FOO).toBe('custom')
  })

  test('throws a ConfigError when ENV_FILE names a missing file', () => {
    const env: Record<string, string | undefined> = { ENV_FILE: 'missing.env' }
    expect(() => loadEnvFile(env, root)).toThrow(ConfigError)
    expect(() => loadEnvFile(env, root)).toThrow(
      `ENV_FILE: file not found: ${join(root, 'missing.env')}`,
    )
  })

  test('an empty real env var does not hide the .env value', () => {
    writeFileSync(join(root, '.env'), 'FOO=file\n')
    const env: Record<string, string | undefined> = { FOO: '' }
    loadEnvFile(env, root)
    expect(env.FOO).toBe('file')
  })

  test('throws a ConfigError when ENV_FILE cannot be read', () => {
    mkdirSync(join(root, 'folder.env'))
    const env: Record<string, string | undefined> = { ENV_FILE: 'folder.env' }
    expect(() => loadEnvFile(env, root)).toThrow(
      new ConfigError(
        `ENV_FILE: cannot read ${join(root, 'folder.env')} (EISDIR)`,
      ),
    )
  })

  test('rethrows errors other than a missing file', () => {
    mkdirSync(join(root, '.env'))
    const env: Record<string, string | undefined> = {}
    let thrown: unknown
    try {
      loadEnvFile(env, root)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).not.toBeInstanceOf(ConfigError)
    expect(thrown).toHaveProperty('code', 'EISDIR')
  })

  test('an empty value in .env counts as unset for the config', () => {
    writeFileSync(join(root, '.env'), 'LOG_LEVEL=\n')
    const env: Record<string, string | undefined> = {}
    loadEnvFile(env, root)
    expect(env.LOG_LEVEL).toBe('')
    expect(
      loadConfig({ ...env, HTTP_CONTACT: 'dev@example.com' }).LOG_LEVEL,
    ).toBe('info')
  })
})

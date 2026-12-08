import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

const packageDir = join(import.meta.dirname, '..')

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'poe2-record-cli-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('record-cli', () => {
  test('with an invalid setting in the environment it exits 1 before any request', () => {
    const envFile = join(dir, 'contact.env')
    writeFileSync(envFile, 'HTTP_CONTACT=cli-test@example.com\n')
    const result = spawnSync(process.execPath, ['src/record-cli.ts'], {
      cwd: packageDir,
      env: { ...process.env, ENV_FILE: envFile, LOG_LEVEL: 'nonsense' },
      encoding: 'utf8',
      timeout: 30_000,
    })
    expect(result.error).toBeUndefined()
    expect(result.stderr).toContain('Invalid configuration')
    expect(result.stderr).toContain('LOG_LEVEL')
    expect(result.stderr).not.toContain('HTTP_CONTACT')
    expect(result.status).toBe(1)
  }, 40_000)

  test('an unknown --source exits 1 before any request', () => {
    const envFile = join(dir, 'contact.env')
    writeFileSync(envFile, 'HTTP_CONTACT=cli-test@example.com\n')
    const result = spawnSync(
      process.execPath,
      ['src/record-cli.ts', '--', '--source', 'nope'],
      {
        cwd: packageDir,
        env: { ...process.env, ENV_FILE: envFile },
        encoding: 'utf8',
        timeout: 30_000,
      },
    )
    expect(result.error).toBeUndefined()
    expect(result.stderr).toContain('unknown source nope')
    expect(result.status).toBe(1)
  }, 40_000)
})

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
  test('without a contact it exits 1 before any request', () => {
    const envFile = join(dir, 'empty.env')
    writeFileSync(envFile, '')
    const result = spawnSync(process.execPath, ['src/record-cli.ts'], {
      cwd: packageDir,
      env: { ...process.env, ENV_FILE: envFile, HTTP_CONTACT: '' },
      encoding: 'utf8',
    })
    expect(result.stderr).toContain('Invalid configuration')
    expect(result.stderr).toContain('HTTP_CONTACT')
    expect(result.status).toBe(1)
  })
})

import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

const entry = join(import.meta.dirname, 'index.ts')
let dir: string
let envFile: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-index-')))
  envFile = join(dir, 'test.env')
  writeFileSync(envFile, '')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function spawnServer(logLevel: string) {
  return spawnSync(process.execPath, [entry], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: logLevel,
      ENV_FILE: envFile,
    },
    encoding: 'utf8',
  })
}

describe('server process', () => {
  test('process exits 1 on an invalid LOG_LEVEL and names it', () => {
    const result = spawnServer('nope-z9')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('LOG_LEVEL: ')
    expect(result.stderr).not.toContain('nope-z9')
    expect(result.stdout).toBe('')
  })

  test('process exits 0 and prints a started line', () => {
    const result = spawnServer('info')
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ msg: 'started', envFile })
  })
})

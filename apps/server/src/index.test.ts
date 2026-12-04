import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closed, collect, waitForLine } from './test-process.ts'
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

function serverEnv(logLevel: string) {
  return {
    ...process.env,
    NODE_ENV: 'test',
    LOG_LEVEL: logLevel,
    ENV_FILE: envFile,
    HTTP_PORT: '0',
    HTTP_CONTACT: 'dev@example.com',
  }
}

function spawnServer(logLevel: string) {
  return spawnSync(process.execPath, [entry], {
    env: serverEnv(logLevel),
    encoding: 'utf8',
    timeout: 20_000,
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

  test('process exits 1 without HTTP_CONTACT and names it', () => {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...serverEnv('info'), HTTP_CONTACT: '' },
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('HTTP_CONTACT: ')
    expect(result.stdout).toBe('')
  })

  test
    .skipIf(process.platform === 'win32')
    .each([['SIGINT'], ['SIGTERM']] as const)(
    'process serves /tools and exits 0 on %s',
    { timeout: 30_000 },
    async signal => {
      const child = spawn(process.execPath, [entry], {
        env: serverEnv('info'),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const stdout = collect(child.stdout)
      const stderr = collect(child.stderr)
      const exit = closed(child, 20_000)
      try {
        const line = await waitForLine(child, stdout, l =>
          l.includes('started'),
        )
        const started = JSON.parse(line) as { url: string; envFile: string }
        expect(started).toMatchObject({ msg: 'started', envFile })
        expect((await fetch(`${started.url}/tools`)).status).toBe(200)
        child.kill(signal)
        expect(await exit).toBe(0)
        expect(stderr.text()).toBe('')
      } finally {
        child.kill('SIGKILL')
      }
    },
  )
})

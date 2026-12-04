import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { start } from './start.ts'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-start-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function run(env: Record<string, string | undefined>) {
  let out = ''
  const errors: string[] = []
  const destination = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      out += chunk.toString()
      callback()
    },
  })
  const code = start({
    env,
    root,
    destination,
    stderr: message => errors.push(message),
  })
  return { code, out, err: errors.join('\n') }
}

describe('start', () => {
  test('logs one started line with the env file path', () => {
    writeFileSync(join(root, '.env'), 'LOG_LEVEL=info\n')
    const { code, out, err } = run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(err).toBe('')
    const lines = out.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      msg: 'started',
      level: 30,
      envFile: join(root, '.env'),
    })
  })

  test('logs envFile null when there is no .env', () => {
    const { code, out } = run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ msg: 'started', envFile: null })
  })

  test('returns 1 and prints the ConfigError without creating a logger', () => {
    const { code, out, err } = run({ NODE_ENV: 'test', LOG_LEVEL: 'nope-z9' })
    expect(code).toBe(1)
    expect(err).toMatch(/^Invalid configuration:\n {2}LOG_LEVEL: /)
    expect(err).not.toContain('nope-z9')
    expect(out).toBe('')
  })

  test('reads .env from the given root', () => {
    writeFileSync(join(root, '.env'), 'LOG_LEVEL=nope-z9\n')
    const { code, out, err } = run({ NODE_ENV: 'test' })
    expect(code).toBe(1)
    expect(err).toContain('LOG_LEVEL: ')
    expect(err).not.toContain('nope-z9')
    expect(out).toBe('')
  })

  test('applies a valid value from .env', () => {
    writeFileSync(join(root, '.env'), 'NODE_ENV=development\n')
    const { code, out } = run({})
    expect(code).toBe(0)
    expect(out).toContain('started')
    expect(out.startsWith('{')).toBe(false)
  })

  test('returns 1 and names ENV_FILE when it cannot be read', () => {
    mkdirSync(join(root, 'folder.env'))
    const { code, out, err } = run({ NODE_ENV: 'test', ENV_FILE: 'folder.env' })
    expect(code).toBe(1)
    expect(err).toBe(
      `ENV_FILE: cannot read ${join(root, 'folder.env')} (EISDIR)`,
    )
    expect(out).toBe('')
  })

  test('returns 1 and names ENV_FILE when it is missing', () => {
    const { code, out, err } = run({
      NODE_ENV: 'test',
      ENV_FILE: 'missing.env',
    })
    expect(code).toBe(1)
    expect(err).toBe(`ENV_FILE: file not found: ${join(root, 'missing.env')}`)
    expect(out).toBe('')
  })

  test('a non-config error prints its stack and returns 1', () => {
    mkdirSync(join(root, '.env'))
    const { code, out, err } = run({ NODE_ENV: 'test' })
    expect(code).toBe(1)
    expect(err).toContain('EISDIR')
    expect(err).toMatch(/\n\s+at /)
    expect(out).toBe('')
  })

  test.each(['DATABASE_URL', 'TEST_DATABASE_URL'])(
    'a non-config error prints a scrubbed stack and returns 1 (%s)',
    key => {
      const url = 'postgres://poe2:pw-start-58@db.example:5432/poe2_dev'
      const destination = new Writable({
        write() {
          throw new Error(`cannot reach ${url}`)
        },
      })
      const errors: string[] = []
      const code = start({
        env: { NODE_ENV: 'test', [key]: url },
        root,
        destination,
        stderr: message => errors.push(message),
      })
      const err = errors.join('\n')
      expect(code).toBe(1)
      expect(err).toContain('cannot reach [REDACTED]')
      expect(err).toMatch(/\n\s+at /)
      expect(err).not.toContain(url)
      expect(err).not.toContain('pw-start-58')
    },
  )

  test('starts without DATABASE_URL', () => {
    const { code, err } = run({ NODE_ENV: 'test' })
    expect(code).toBe(0)
    expect(err).toBe('')
  })
})

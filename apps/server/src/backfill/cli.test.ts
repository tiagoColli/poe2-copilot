import { execFileSync } from 'node:child_process'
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
import { findRepoRoot, resolveRawStoreRoot, sha256Hex } from '@poe2/core'
import { backfillAdapters } from '@poe2/sources/backfill'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createRuntime, type RuntimeOptions } from '../runtime.ts'
import { runBackfillCli } from './cli.ts'
import { createTally } from './report.ts'
import type { RunBackfillOptions } from './run.ts'

const LOCAL_URL = 'postgres://u:secret-pw-91@127.0.0.1:1/x_test'

let root: string
let built: RuntimeOptions[]
let closed: number

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-backfill-cli-')))
  built = []
  closed = 0
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

type Run = (
  options: RunBackfillOptions,
) => Promise<ReturnType<ReturnType<typeof createTally>['summary']>>

const cleanRun: Run = () => Promise.resolve(createTally({}).summary())

async function cli({
  env = {},
  argv = ['--ninja', 'Runes of Aldur'],
  run = cleanRun,
  http,
}: {
  env?: Record<string, string | undefined>
  argv?: string[]
  run?: Run
  http?: ReturnType<typeof createRuntime>['http']
} = {}) {
  const out: string[] = []
  const err: string[] = []
  const code = await runBackfillCli({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      HTTP_CONTACT: 'dev@example.com',
      DATABASE_URL: LOCAL_URL,
      ...env,
    },
    argv,
    root,
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    destination: new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
    }),
    createRuntime: options => {
      built.push(options)
      const runtime = createRuntime(options)
      return {
        ...runtime,
        ...(http === undefined ? {} : { http }),
        close: async () => {
          closed += 1
          await runtime.close()
        },
      }
    },
    runBackfill: run,
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('runBackfillCli', () => {
  test('no league arguments prints the usage and builds nothing', async () => {
    const { code, err } = await cli({ argv: [] })
    expect(code).toBe(1)
    expect(err).toContain('name at least one league')
    expect(err).toContain('Usage: pnpm backfill')
    expect(built).toHaveLength(0)
  })

  test('refuses a non-local DATABASE_URL before any request', async () => {
    const { code, err } = await cli({
      env: {
        DATABASE_URL: 'postgres://poe2:fly-pw-3@poe2-db.flycast:5432/poe2',
      },
    })
    expect(code).toBe(1)
    expect(err).toMatch(/must point at a database on this machine/)
    expect(err).not.toContain('fly-pw-3')
    expect(built).toHaveLength(0)
  })

  test.each(['.env.shared', 'config/.env.shared'])(
    'refuses ENV_FILE=%s before reading it',
    async envFile => {
      mkdirSync(join(root, 'config'), { recursive: true })
      writeFileSync(
        join(root, envFile),
        'DATABASE_URL=postgres://u:shared-pw-7@127.0.0.1:5432/poe2\n',
      )
      const { code, err } = await cli({
        env: { ENV_FILE: envFile, DATABASE_URL: undefined },
      })
      expect(code).toBe(1)
      expect(err).toMatch(/shared database/)
      expect(err).not.toContain('shared-pw-7')
      expect(built).toHaveLength(0)
    },
  )

  test('a missing DATABASE_URL is refused', async () => {
    const { code, err } = await cli({ env: { DATABASE_URL: undefined } })
    expect(code).toBe(1)
    expect(err).toBe('DATABASE_URL is not set')
    expect(built).toHaveLength(0)
  })

  test('a run with one failure prints the report, exits 1 and closes the runtime', async () => {
    const run: Run = () => {
      const tally = createTally({})
      tally.record(
        { source: 'poe-ninja', league: 'L', type: 'Currency', dataset: 'd' },
        'failed',
        'HTTP 404',
      )
      return Promise.resolve(tally.summary())
    }
    const { code, out } = await cli({ run })
    expect(code).toBe(1)
    expect(out).toContain('poe-ninja d: HTTP 404')
    expect(closed).toBe(1)
  })

  test('a clean run exits 0 and closes the runtime once', async () => {
    const { code, out } = await cli()
    expect(code).toBe(0)
    expect(out).toContain('source')
    expect(closed).toBe(1)
  })

  test('a run that throws exits 1, scrubbed, and closes the runtime', async () => {
    const run: Run = () => Promise.reject(new Error(`boom at ${LOCAL_URL}`))
    const { code, err } = await cli({ run })
    expect(code).toBe(1)
    expect(err).toMatch(/^backfill failed: boom/)
    expect(err).not.toContain('secret-pw-91')
    expect(closed).toBe(1)
  })

  test('a run that throws with the bare database password is scrubbed', async () => {
    const run: Run = () =>
      Promise.reject(new Error('password secret-pw-91 was refused'))
    const { code, err } = await cli({ run })
    expect(code).toBe(1)
    expect(err).toMatch(/^backfill failed: password/)
    expect(err).not.toContain('secret-pw-91')
  })

  test('a password read from the .env file is scrubbed too', async () => {
    writeFileSync(
      join(root, '.env'),
      'DATABASE_URL=postgres://u:file-pw-55@127.0.0.1:1/x_test\n',
    )
    const run: Run = () =>
      Promise.reject(new Error('password file-pw-55 was refused'))
    const { code, err } = await cli({ run, env: { DATABASE_URL: undefined } })
    expect(code).toBe(1)
    expect(err).not.toContain('file-pw-55')
  })

  test('each source is fetched through the runtime client from its own origin', async () => {
    const asked: { source: string; url: string; endpoint: string }[] = []
    const http = {
      getCached: (source: string, url: string, init: { endpoint: string }) => {
        asked.push({ source, url, endpoint: init.endpoint })
        return Promise.resolve({
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('[]'),
          fetchedAt: new Date(0),
          cache: 'bypass' as const,
        })
      },
    } as unknown as ReturnType<typeof createRuntime>['http']
    const run: Run = async options => {
      await options.fetch('poe-ninja', 'leagues', {})
      await options.fetch('poe2scout', 'leagues', {})
      return cleanRun(options)
    }
    await cli({ run, http })
    expect(asked).toEqual([
      {
        source: 'poe-ninja',
        url: expect.stringMatching(/^https:\/\/poe\.ninja\//) as string,
        endpoint: 'leagues',
      },
      {
        source: 'poe2scout',
        url: 'https://api.poe2scout.com/poe2/Leagues',
        endpoint: 'leagues',
      },
    ])
  })

  test('builds one runtime with both backfill adapters and passes the leagues', async () => {
    let seen: RunBackfillOptions | undefined
    const run: Run = options => {
      seen = options
      return cleanRun(options)
    }
    await cli({
      run,
      argv: ['--ninja', 'A', '--scout', 'B', '--scout', 'C'],
    })
    expect(built).toHaveLength(1)
    expect(built[0]?.adapters).toBe(backfillAdapters)
    expect(seen?.leagues).toEqual({ ninja: ['A'], scout: ['B', 'C'] })
  })

  test('a relative RAW_STORE_PATH is resolved from the repo root, not the cwd', async () => {
    const bytes = Buffer.from('{"stored":true}')
    const hash = sha256Hex(bytes)
    const dir = join(root, 'raw-here', 'sha256', hash.slice(0, 2))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, hash), bytes)
    let read = ''
    const run: Run = async options => {
      read = (await options.store.get(hash)).toString()
      return cleanRun(options)
    }
    expect(process.cwd()).not.toBe(root)
    const { code } = await cli({ run, env: { RAW_STORE_PATH: 'raw-here' } })
    expect(code).toBe(0)
    expect(read).toBe('{"stored":true}')
  })

  test('the default raw store root is git-ignored', () => {
    const repo = findRepoRoot() ?? ''
    const rawRoot = resolveRawStoreRoot('data/raw', { repoRoot: repo })
    const file = join(rawRoot, 'sha256', 'aa', 'a'.repeat(64))
    expect(() =>
      execFileSync('git', ['check-ignore', '-q', file], { cwd: repo }),
    ).not.toThrow()
  })
})

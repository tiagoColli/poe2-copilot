import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { JobList } from '@poe2/jobs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { startWorker } from './worker.ts'

const DUMMY_URL = 'postgres://u:secret-pw-91@127.0.0.1:1/x_test'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-worker-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function run(
  env: Record<string, string | undefined>,
  jobs?: JobList,
): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  const errors: string[] = []
  const result = await startWorker({
    env: { NODE_ENV: 'test', HTTP_CONTACT: 'dev@example.com', ...env },
    root,
    destination: new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        out += chunk.toString()
        callback()
      },
    }),
    stderr: message => {
      errors.push(message)
    },
    ...(jobs === undefined ? {} : { jobs }),
  })
  if (result.code === 0) await result.close()
  return { code: result.code, out, err: errors.join('\n') }
}

describe('startWorker', () => {
  test('fails without DATABASE_URL', async () => {
    const { code, err } = await run({})
    expect(code).toBe(1)
    expect(err).toMatch(/^DATABASE_URL is required/)
  })

  test('an unknown name in JOBS_DISABLED_SCHEDULES fails start with a ConfigError', async () => {
    const { code, err, out } = await run({
      DATABASE_URL: DUMMY_URL,
      JOBS_DISABLED_SCHEDULES: 'noop,nope-x7',
    })
    expect(code).toBe(1)
    expect(err).toBe('JOBS_DISABLED_SCHEDULES: unknown job "nope-x7"')
    expect(out).toBe('')
  })

  test('scrubs the database URL from an unexpected error', async () => {
    const leaky = {
      get: () => {
        throw new Error(`cannot use ${DUMMY_URL}`)
      },
    } as unknown as JobList
    const { code, err } = await run(
      { DATABASE_URL: DUMMY_URL, JOBS_DISABLED_SCHEDULES: 'noop' },
      leaky,
    )
    expect(code).toBe(1)
    expect(err).toContain('cannot use')
    expect(err).not.toContain(DUMMY_URL)
    expect(err).not.toContain('secret-pw-91')
  })
})

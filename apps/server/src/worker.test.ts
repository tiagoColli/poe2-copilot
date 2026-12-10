import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { JobList, JobRunnerOptions } from '@poe2/jobs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createRuntime } from './runtime.ts'
import { startWorker } from './worker.ts'

const modelLoads = vi.hoisted(() => ({ count: 0 }))

vi.mock('@poe2/model', async importOriginal => {
  modelLoads.count += 1
  return importOriginal<typeof import('@poe2/model')>()
})

const DUMMY_URL = 'postgres://u:secret-pw-91@127.0.0.1:1/x_test'

let root: string
let built: number
let closed: number
let hosted: boolean[]

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-worker-')))
  built = 0
  closed = 0
  hosted = []
  modelLoads.count = 0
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
    createRuntime: options => {
      built += 1
      hosted.push(options.config.HOSTED)
      const runtime = createRuntime(options)
      return {
        ...runtime,
        close: async () => {
          closed += 1
          await runtime.close()
        },
      }
    },
  })
  if (result.code === 0) await result.close()
  return { code: result.code, out, err: errors.join('\n') }
}

describe('startWorker', () => {
  test('fails without DATABASE_URL', async () => {
    const { code, err } = await run({})
    expect(code).toBe(1)
    expect(err).toMatch(/^DATABASE_URL is required/)
    expect([built, closed]).toEqual([0, 0])
  })

  test('a worker that fails after the runtime is built closes it once', async () => {
    const { code } = await run({
      DATABASE_URL: DUMMY_URL,
      JOBS_DISABLED_SCHEDULES: 'nope-x7',
    })
    expect(code).toBe(1)
    expect([built, closed]).toEqual([1, 1])
  })

  test('a hosted worker needs no SERVER_TOKEN and builds a hosted runtime', async () => {
    const { code, err } = await run({
      DATABASE_URL: DUMMY_URL,
      HOSTED: 'true',
      JOBS_DISABLED_SCHEDULES: 'nope-x7',
    })
    expect(code).toBe(1)
    expect(err).toBe('JOBS_DISABLED_SCHEDULES: unknown job "nope-x7"')
    expect(hosted).toEqual([true])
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

  test('passes a run store and a redactor built from the config’s secrets', async () => {
    const seen: JobRunnerOptions[] = []
    let stopped = 0
    const result = await startWorker({
      env: {
        NODE_ENV: 'test',
        HTTP_CONTACT: 'dev@example.com',
        DATABASE_URL: DUMMY_URL,
      },
      root,
      destination: new Writable({
        write(_chunk, _encoding, callback) {
          callback()
        },
      }),
      startJobRunner: options => {
        seen.push(options)
        return Promise.resolve({
          boss: {} as never,
          stop: () => {
            stopped += 1
            return Promise.resolve()
          },
        })
      },
    })
    expect(result.code).toBe(0)
    if (result.code === 0) await result.close()
    expect(seen).toHaveLength(1)
    const runtime = seen[0]?.runtime
    expect(typeof runtime?.runStore.open).toBe('function')
    expect(runtime?.redactor.text(`dial ${DUMMY_URL} now`)).toBe(
      'dial [REDACTED] now',
    )
    expect(stopped).toBe(1)
  })

  async function startWith(env: Record<string, string>) {
    const seen: JobRunnerOptions[] = []
    const result = await startWorker({
      env: {
        NODE_ENV: 'test',
        HTTP_CONTACT: 'dev@example.com',
        DATABASE_URL: DUMMY_URL,
        ...env,
      },
      root,
      destination: new Writable({
        write(_chunk, _encoding, callback) {
          callback()
        },
      }),
      startJobRunner: options => {
        seen.push(options)
        return Promise.resolve({
          boss: {} as never,
          stop: () => Promise.resolve(),
        })
      },
    })
    expect(result.code).toBe(0)
    if (result.code === 0) await result.close()
    return seen[0]?.runtime
  }

  test('the worker passes the chat job settings of its config to the runner', async () => {
    const runtime = await startWith({
      CHAT_SUMMARY_QUIET_MINUTES: '45',
      CHAT_SUMMARY_BATCH: '4',
      CHAT_RETENTION_DAYS: '20',
    })
    expect(runtime?.settings).toEqual({
      CHAT_SUMMARY_QUIET_MINUTES: 45,
      CHAT_SUMMARY_BATCH: 4,
      CHAT_RETENTION_DAYS: 20,
      CHAT_PURGE_GRACE_DAYS: 14,
      MEMORY_MAX_PROPOSALS: 5,
      MEMORY_REVIEWS_PER_USER_PER_DAY: 5,
      MEMORY_MAX_ENTRIES: 20,
    })
  })

  test('without OPENROUTER_API_KEY the worker starts, binds no model and never loads @poe2/model', async () => {
    const runtime = await startWith({})
    expect(runtime?.model).toBeUndefined()
    expect(modelLoads.count).toBe(0)
  })

  test('with OPENROUTER_API_KEY the worker binds a model client to the system recorder', async () => {
    const runtime = await startWith({
      OPENROUTER_API_KEY: 'sk-or-test-key-1234567890',
    })
    expect(typeof runtime?.model?.generate).toBe('function')
    expect(typeof runtime?.model?.lookupGeneration).toBe('function')
    expect(modelLoads.count).toBe(1)
  })
})

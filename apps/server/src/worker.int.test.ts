import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { installJobSchema } from '@poe2/db'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { startWorker } from './worker.ts'

loadEnvFile(process.env)
const testUrl = loadDatabaseConfig(process.env).TEST_DATABASE_URL
if (testUrl === undefined) throw new Error('TEST_DATABASE_URL is required')
const url: string = testUrl

const schema = `pgboss_w_${randomBytes(4).toString('hex')}`
let root: string

async function query(text: string): Promise<void> {
  const client = new pg.Client({ connectionString: url })
  try {
    await client.connect()
    await client.query(text)
  } finally {
    await client.end()
  }
}

async function dropSchema(name: string): Promise<void> {
  await query(`drop schema if exists "${name}" cascade`)
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-worker-int-')))
  await installJobSchema(url, schema)
})

afterAll(async () => {
  rmSync(root, { recursive: true, force: true })
  await dropSchema(schema)
})

function workerEnv() {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    HTTP_CONTACT: 'dev@example.com',
    DATABASE_URL: url,
  }
}

describe('startWorker against the test database', () => {
  test('logs worker started with the job names and closes once', async () => {
    const out = capture()
    const errors: string[] = []
    const result = await startWorker({
      env: workerEnv(),
      root,
      destination: out.stream,
      stderr: message => {
        errors.push(message)
      },
      schema,
    })
    expect(errors).toEqual([])
    if (result.code !== 0) throw new Error('worker did not start')
    expect(out.lines()).toContainEqual(
      expect.objectContaining({ msg: 'worker started', jobs: ['noop'] }),
    )
    expect(out.lines()).toContainEqual(
      expect.objectContaining({ msg: 'schedules synced', scheduled: ['noop'] }),
    )
    await expect(result.close()).resolves.toBeUndefined()
    await expect(result.close()).resolves.toBeUndefined()
  })

  test('fails with a migrate hint when the job schema is not installed', async () => {
    const missing = `pgboss_m_${randomBytes(4).toString('hex')}`
    const errors: string[] = []
    try {
      const result = await startWorker({
        env: workerEnv(),
        root,
        destination: capture().stream,
        stderr: message => {
          errors.push(message)
        },
        schema: missing,
      })
      expect(result.code).toBe(1)
    } finally {
      await dropSchema(missing)
    }
    const err = errors.join('\n')
    expect(err).toBe('Job tables are missing: run pnpm db:migrate')
    expect(err).not.toContain(url)
  })

  test('fails with a migrate hint when the job schema is older than pg-boss', async () => {
    const stale = `pgboss_s_${randomBytes(4).toString('hex')}`
    const errors: string[] = []
    try {
      await installJobSchema(url, stale)
      await query(`update "${stale}".version set version = version - 1`)
      const result = await startWorker({
        env: workerEnv(),
        root,
        destination: capture().stream,
        stderr: message => {
          errors.push(message)
        },
        schema: stale,
      })
      expect(result.code).toBe(1)
    } finally {
      await dropSchema(stale)
    }
    expect(errors.join('\n')).toBe(
      'Job tables are out of date: run pnpm db:migrate',
    )
  })
})

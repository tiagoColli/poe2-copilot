import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import type { JobControl } from '@poe2/jobs'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import {
  createAdminServer,
  databaseName,
  openAdminDb,
  startAdmin,
  type StartAdminOptions,
} from './start.ts'

let root: string
const blockers: Server[] = []

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'poe2-admin-start-'))
})

afterEach(async () => {
  for (const server of blockers.splice(0)) {
    await new Promise(resolve => server.close(resolve))
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

type FakeOptions = {
  controlClose?: () => Promise<void>
  dbClose?: () => Promise<void>
}

function fakes(order: string[] = [], overrides: FakeOptions = {}) {
  const close = vi.fn(() => {
    order.push('control')
    return overrides.controlClose?.() ?? Promise.resolve()
  })
  const control: JobControl = {
    list: () => [],
    start: () => Promise.reject(new Error('not used')),
    status: () => Promise.resolve(undefined),
    close,
  }
  const options: Partial<StartAdminOptions> = {
    openDb: () =>
      ({
        db: {},
        pool: { query: () => Promise.resolve({ rows: [{ ready: true }] }) },
        close: vi.fn(() => {
          order.push('db')
          return overrides.dbClose?.() ?? Promise.resolve()
        }),
      }) as unknown as ReturnType<NonNullable<StartAdminOptions['openDb']>>,
    createControl: () => control,
  }
  return { close, options }
}

const env = (overrides: Record<string, string> = {}) => ({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://u:pw@127.0.0.1:5432/poe2_x',
  RAW_STORE_PATH: join(root, 'raw'),
  ADMIN_PORT: '0',
  ...overrides,
})

async function busyPort(): Promise<number> {
  const server = createServer()
  blockers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('port')
  return address.port
}

describe('startAdmin', () => {
  test('E5: ADMIN_PORT in use fails with code 1 and names the port', async () => {
    const port = await busyPort()
    const errors: string[] = []
    const order: string[] = []
    const result = await startAdmin({
      env: env({ ADMIN_PORT: String(port) }),
      root,
      stderr: message => errors.push(message),
      ...fakes(order).options,
    })
    expect(result).toEqual({ code: 1 })
    expect(errors).toEqual([`ADMIN_PORT ${String(port)} is already in use`])
    expect(order).toEqual(['control', 'db'])
  })

  test('E6: no DATABASE_URL fails with the ConfigError', async () => {
    const errors: string[] = []
    const rest: Record<string, string> = env()
    delete rest.DATABASE_URL
    const result = await startAdmin({
      env: rest,
      root,
      stderr: message => errors.push(message),
    })
    expect(result).toEqual({ code: 1 })
    expect(errors).toEqual(['DATABASE_URL is required for the admin API'])
  })

  test('E6: an unreachable database fails with its host and no password', async () => {
    const errors: string[] = []
    const result = await startAdmin({
      env: env({ DATABASE_URL: 'postgres://u:sekret-pw@127.0.0.1:1/poe2_x' }),
      root,
      stderr: message => errors.push(message),
    })
    expect(result).toEqual({ code: 1 })
    expect(errors.join('\n')).toContain(
      'cannot reach the database at 127.0.0.1:1/poe2_x',
    )
    expect(errors.join('\n')).not.toContain('sekret-pw')
  })

  test('E7: close twice closes once, the control before the pool', async () => {
    const order: string[] = []
    const { close, options } = fakes(order)
    const result = await startAdmin({ env: env(), root, ...options })
    if (result.code !== 0) throw new Error('admin did not start')
    await Promise.all([result.close(), result.close()])
    await result.close()
    expect(order).toEqual(['control', 'db'])
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('a failing control close still closes the pool, and close rejects with it', async () => {
    const order: string[] = []
    const failure = new Error('control close failed')
    const { options } = fakes(order, {
      controlClose: () => Promise.reject(failure),
    })
    const result = await startAdmin({ env: env(), root, ...options })
    if (result.code !== 0) throw new Error('admin did not start')
    await expect(result.close()).rejects.toBe(failure)
    expect(order).toEqual(['control', 'db'])
  })

  test('a failing control close at a failed start still closes the pool', async () => {
    const port = await busyPort()
    const order: string[] = []
    const { options } = fakes(order, {
      controlClose: () => Promise.reject(new Error('control close failed')),
    })
    const result = await startAdmin({
      env: env({ ADMIN_PORT: String(port) }),
      root,
      stderr: () => undefined,
      ...options,
    })
    expect(result).toEqual({ code: 1 })
    expect(order).toEqual(['control', 'db'])
  })

  test('a pool close that hangs gives up after the close timeout', async () => {
    const { options } = fakes([], {
      dbClose: () => new Promise(() => undefined),
    })
    const result = await startAdmin({
      env: env(),
      root,
      dbCloseTimeoutMs: 50,
      ...options,
    })
    if (result.code !== 0) throw new Error('admin did not start')
    await expect(result.close()).resolves.toBeUndefined()
  })

  test('the admin pool has the statement and connect timeouts and logs pool errors without the password', async () => {
    const logs = capture()
    const logger = createLogger(
      { level: 'info', nodeEnv: 'test', secrets: {} },
      logs.stream,
    )
    const url = 'postgres://u:sekret-pw@127.0.0.1:1/poe2_x'
    const handle = openAdminDb(url, logger)
    try {
      expect(handle.pool.options).toMatchObject({
        statement_timeout: 15_000,
        connectionTimeoutMillis: 5000,
      })
      handle.pool.emit('error', new Error(`lost ${url}`))
      expect(logs.text()).toContain('database pool error')
      expect(logs.text()).not.toContain('sekret-pw')
    } finally {
      await handle.close()
    }
  })

  test('a handler that rejects answers 500 instead of an unhandled rejection', async () => {
    const logs = capture()
    const server = createAdminServer(
      () => Promise.reject(new Error('boom')),
      createLogger(
        { level: 'info', nodeEnv: 'test', secrets: {} },
        logs.stream,
      ),
    )
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/admin/x`)
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'internal' })
      expect(logs.text()).toContain('admin request failed')
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })

  test('databaseName keeps host, port and name, never the user or password', () => {
    expect(databaseName('postgres://me:secret@localhost:16380/poe2')).toBe(
      'localhost:16380/poe2',
    )
  })
})

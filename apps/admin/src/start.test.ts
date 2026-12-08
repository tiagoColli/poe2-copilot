import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { databaseName, startAdmin, type StartAdminOptions } from './start.ts'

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

function fakes(order: string[] = []) {
  const close = vi.fn(() => {
    order.push('control')
    return Promise.resolve()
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
          return Promise.resolve()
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

  test('databaseName keeps host, port and name, never the user or password', () => {
    expect(databaseName('postgres://me:secret@localhost:16380/poe2')).toBe(
      'localhost:16380/poe2',
    )
  })
})

import { ConfigError, createLogger, createRedactor } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import type { Db } from '@poe2/db'
import type pg from 'pg'
import type { ConstructorOptions } from 'pg-boss'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import {
  createJobControl,
  type ControlBoss,
  type JobControlOptions,
} from './control.ts'
import { defineJob } from './define.ts'
import { createJobList } from './list.ts'

const plain = defineJob({
  name: 'plain',
  description: 'not for chat',
  data: z.object({}),
  handler: () => null,
})
const chatty = defineJob({
  name: 'chatty',
  description: 'for chat',
  data: z.object({}),
  chat: true,
  handler: () => null,
})

type FakeBoss = ControlBoss & {
  options: ConstructorOptions
  emit: (event: 'error', error: Error) => void
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

let out: Capture
let built: FakeBoss[]
let startResults: (Error | undefined)[]

function fakeBoss(options: ConstructorOptions): FakeBoss {
  const listeners: ((error: Error) => void)[] = []
  const result = startResults.shift()
  const boss = {
    options,
    start: vi.fn(() =>
      result === undefined ? Promise.resolve() : Promise.reject(result),
    ),
    stop: vi.fn(() => Promise.resolve()),
    send: vi.fn(() => Promise.resolve('id')),
    on: vi.fn((_event: string, fn: (error: Error) => void) => {
      listeners.push(fn)
    }),
    emit: (_event: 'error', error: Error) => {
      for (const fn of listeners) fn(error)
    },
  }
  built.push(boss as unknown as FakeBoss)
  return boss as unknown as FakeBoss
}

beforeEach(() => {
  out = capture()
  built = []
  startResults = []
})

function control(overrides: Partial<JobControlOptions> = {}) {
  return createJobControl({
    pool: { query: () => Promise.resolve({ rows: [] }) } as unknown as pg.Pool,
    db: Symbol('db') as unknown as Db,
    jobs: createJobList([plain, chatty]),
    redactor: createRedactor({}),
    logger: createLogger(
      { level: 'debug', nodeEnv: 'test', secrets: {} },
      out.stream,
    ),
    trigger: 'cli',
    scope: 'all',
    createBoss: fakeBoss,
    ...overrides,
  })
}

async function bootError(c: ReturnType<typeof control>): Promise<unknown> {
  return c.start('plain', {}, null).catch((error: unknown) => error)
}

describe('job control: the lazy pg-boss', () => {
  test('B1 a control that never starts a job never builds pg-boss', async () => {
    const c = control()
    c.list()
    await c.status('not-a-run')
    await c.start('nope', {}, null)
    await c.close()
    expect(built).toEqual([])
  })

  test('B2 two starts at once start pg-boss once', async () => {
    startResults = [new Error('stop here')]
    const c = control()
    await Promise.allSettled([
      c.start('plain', {}, null),
      c.start('plain', {}, null),
    ])
    expect(built).toHaveLength(1)
    expect(built[0]?.start).toHaveBeenCalledTimes(1)
  })

  test('B3 a failed start is not kept: the next call starts again', async () => {
    startResults = [new Error('db down'), new Error('again')]
    const c = control()
    await expect(c.start('plain', {}, null)).rejects.toThrow('db down')
    await expect(c.start('plain', {}, null)).rejects.toThrow('again')
    expect(built).toHaveLength(2)
    expect(built[0]?.stop).toHaveBeenCalledWith({ graceful: false })
  })

  test.each([
    ['pg-boss is not installed', 'Job tables are missing: run pnpm db:migrate'],
    [
      'pg-boss requires migrations',
      'Job tables are out of date: run pnpm db:migrate',
    ],
  ])('B4 a start error "%s" becomes a ConfigError', async (message, want) => {
    startResults = [new Error(message)]
    const error = await bootError(control())
    expect(error).toBeInstanceOf(ConfigError)
    expect((error as Error).message).toBe(want)
  })

  test('B5 a pg-boss error is logged as job control error, scrubbed, and not thrown', async () => {
    startResults = [new Error('stop here')]
    const c = control({
      redactor: createRedactor({ DATABASE_URL: 'postgres://u:pw-9f2c@h/db' }),
    })
    await c.start('plain', {}, null).catch(() => undefined)
    expect(() =>
      built[0]?.emit(
        'error',
        new Error('lost connection to postgres://u:pw-9f2c@h/db'),
      ),
    ).not.toThrow()
    const line = out.lines().find(l => l.msg === 'job control error')
    expect(line).toMatchObject({ level: 50 })
    expect(JSON.stringify(line)).toContain('lost connection to')
    expect(JSON.stringify(line)).not.toContain('pw-9f2c')
  })

  test('B9 a database that does not answer the first query fails the start before pg-boss is built', async () => {
    const c = control({
      pool: {
        query: () => Promise.reject(new Error('connection timeout')),
      } as unknown as pg.Pool,
    })
    await expect(c.start('plain', {}, null)).rejects.toThrow(
      'connection timeout',
    )
    expect(built).toEqual([])
  })

  test('B6 close twice stops pg-boss once', async () => {
    startResults = [undefined]
    const c = control()
    await c.start('plain', {}, null).catch(() => undefined)
    expect(built[0]?.start).toHaveBeenCalledTimes(1)
    await Promise.all([c.close(), c.close()])
    await c.close()
    expect(built[0]?.stop).toHaveBeenCalledTimes(1)
  })

  test('B7 the chat scope lists only chat jobs', () => {
    expect(
      control({ scope: 'chat' })
        .list()
        .map(j => j.name),
    ).toEqual(['chatty'])
    expect(
      control()
        .list()
        .map(j => j.name),
    ).toEqual(['plain', 'chatty'])
  })

  test('B8 pg-boss is built send-only, on the given pool, in the given schema', async () => {
    startResults = [new Error('stop here')]
    const c = control({ bossSchema: 'pgboss_x' })
    await c.start('plain', {}, null).catch(() => undefined)
    expect(built[0]?.options).toMatchObject({
      schema: 'pgboss_x',
      migrate: false,
      supervise: false,
      schedule: false,
      registerInstance: false,
      db: { executeSql: expect.any(Function) as unknown },
    })
  })

  test('a start after close is refused', async () => {
    const c = control()
    await c.close()
    await expect(c.start('plain', {}, null)).rejects.toThrow(
      'job control is closed',
    )
  })

  test('a refusal needs no pg-boss', async () => {
    const c = control({ scope: 'chat' })
    expect(await c.start('plain', {}, null)).toEqual({
      refused: 'unknown_job',
      message: 'unknown job: plain',
    })
    expect(built).toEqual([])
  })
})

describe('job control: the start lock timeout', () => {
  test.each([0, -1, 1.5, Number.NaN])(
    'T7 a start lock timeout of %s ms is refused when the control is made',
    ms => {
      expect(() => control({ startLockTimeoutMs: ms })).toThrow(
        `startLockTimeoutMs must be a whole number of milliseconds above 0, got ${String(ms)}`,
      )
    },
  )
})

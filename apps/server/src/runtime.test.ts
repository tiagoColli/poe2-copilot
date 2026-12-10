import {
  createServer as createNetServer,
  type AddressInfo,
  type Socket,
} from 'node:net'
import {
  appVersion,
  createLogger,
  HttpOriginError,
  HttpRequestError,
  type Logger,
} from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { createJobList, defineJob } from '@poe2/jobs'
import { createSources, SourceRefusedError, type Sources } from '@poe2/sources'
import pg from 'pg'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import {
  closeAll,
  closeOnFailure,
  createRuntime,
  DB_CLOSE_TIMEOUT_MS,
  DB_CONNECT_TIMEOUT_MS,
  FALLBACK_TIMEOUT_MS,
  STORE_GUARD_MS,
  type Runtime,
  type RuntimeOptions,
} from './runtime.ts'
import {
  closedPortUrl,
  startSourceServer,
  type SourceServer,
} from './test-source-server.ts'
import { testAdapter, testAdapters } from './test-tools.ts'

const CLOSED_PORT_TIMEOUT = 15_000
const CONTACT = 'dev@example.com'

let source: SourceServer
let out: Capture
let logger: Logger
let opened: Runtime[]
let cleanups: (() => Promise<void> | void)[]

beforeEach(async () => {
  source = await startSourceServer()
  out = capture()
  logger = createLogger(
    { level: 'info', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  opened = []
  cleanups = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups) await cleanup()
  for (const runtime of opened) await runtime.close()
  await source.close()
})

const demo = () => testAdapter('demo', source.base)

function runtime(
  databaseUrl?: string,
  adapters = testAdapters({ demo: source.base }),
  timeouts: Pick<
    RuntimeOptions,
    'dbConnectTimeoutMs' | 'dbCloseTimeoutMs' | 'jobs'
  > = {},
): Runtime {
  const built = createRuntime({
    ...timeouts,
    config: {
      HTTP_CONTACT: CONTACT,
      HTTP_MAX_WAIT_MS: 30000,
      DATABASE_URL: databaseUrl,
      HOSTED: false,
    },
    logger,
    adapters,
  })
  opened.push(built)
  return built
}

function demoSources(built: Runtime): Sources<'demo'> {
  return built.sources
}

async function fetchTwice(built: Runtime) {
  const first = await demoSources(built).fetch(demo(), 'list', {})
  const second = await demoSources(built).fetch(demo(), 'list', {})
  return [first.cache, second.cache]
}

const lines = (msg: string) => out.lines().filter(line => line.msg === msg)

async function closedDatabaseUrl(): Promise<string> {
  const url = new URL(await closedPortUrl('postgres'))
  url.username = 'u'
  url.password = 'tok-db-3'
  url.pathname = '/db'
  return url.href
}

/** A database that accepts the connection and never answers. */
async function hangingDatabaseUrl(): Promise<string> {
  const sockets: Socket[] = []
  const server = createNetServer(socket => {
    sockets.push(socket)
    socket.on('error', () => undefined)
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy()
    return new Promise<void>(resolve => {
      server.close(() => {
        resolve()
      })
    })
  })
  const { port } = server.address() as AddressInfo
  return `postgres://u:tok-db-3@127.0.0.1:${String(port)}/db`
}

describe('createRuntime', () => {
  test('settings.memoryMaxEntries comes from MEMORY_MAX_ENTRIES and defaults to 20', () => {
    expect(runtime().settings.memoryMaxEntries).toBe(20)
    const built = createRuntime({
      adapters: testAdapters({ demo: source.base }),
      logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
      config: {
        HTTP_CONTACT: CONTACT,
        HTTP_MAX_WAIT_MS: 30000,
        HOSTED: false,
        MEMORY_MAX_ENTRIES: 3,
      },
    })
    opened.push(built)
    expect(built.settings.memoryMaxEntries).toBe(3)
  })

  test('without DATABASE_URL the cache is in memory and the second call is a hit', async () => {
    const built = runtime()
    expect(built.db).toBeUndefined()
    expect(built.cacheStore).toBe('memory')
    expect(await fetchTwice(built)).toEqual(['miss', 'hit'])
    expect(source.seen).toHaveLength(1)
    expect(source.seen[0]?.userAgent).toBe(
      `poe2-copilot/${appVersion()} (contact: ${CONTACT})`,
    )
  })

  test(
    'a configured database on a closed port falls back to memory',
    async () => {
      const built = runtime(await closedDatabaseUrl())
      expect(built.db).toBeDefined()
      expect(built.cacheStore).toBe('postgres')
      expect(await fetchTwice(built)).toEqual(['miss', 'hit'])
      expect(source.seen).toHaveLength(1)
      expect(lines('http cache fallback')).toHaveLength(1)
      expect(lines('http cache store error')).toEqual([])
      expect(out.text()).not.toContain('tok-db-3')
    },
    CLOSED_PORT_TIMEOUT,
  )

  test(
    'close twice closes the client and the pool once',
    async () => {
      const built = runtime(await closedDatabaseUrl())
      const pool = (built.db as unknown as { $client: pg.Pool }).$client
      const end = vi.spyOn(pool, 'end')
      await fetchTwice(built)
      await Promise.all([built.close(), built.close()])
      await built.close()
      expect(end).toHaveBeenCalledTimes(1)
      await expect(
        built.http.getCached('demo', `${source.base}/after-close`),
      ).rejects.toMatchObject({ code: 'UND_ERR_DESTROYED' })
      await expect(pool.query('select 1')).rejects.toThrow(/after calling end/)
    },
    CLOSED_PORT_TIMEOUT,
  )

  test(
    'the client is built with a store in both branches',
    async () => {
      for (const url of [undefined, await closedDatabaseUrl()]) {
        const built = runtime(url)
        const { cache } = await demoSources(built).fetch(demo(), 'list', {})
        expect(cache).not.toBe('bypass')
      }
    },
    CLOSED_PORT_TIMEOUT,
  )

  test('the default runtime pins poe-ninja to its origin and knows no other source', async () => {
    const built = createRuntime({
      config: {
        HTTP_CONTACT: CONTACT,
        HTTP_MAX_WAIT_MS: 30000,
        DATABASE_URL: undefined,
        HOSTED: false,
      },
      logger,
    })
    opened.push(built)
    const elsewhere = `${source.base}/x`
    const pinned: unknown = await built.http
      .getCached('poe-ninja', elsewhere)
      .catch((error: unknown) => error)
    expect(pinned).toBeInstanceOf(HttpOriginError)
    expect(pinned).toMatchObject({
      source: 'poe-ninja',
      origin: 'https://poe.ninja',
    })
    expect(source.seen).toEqual([])
    const unknown: unknown = await built.http
      .getCached('not-a-source', elsewhere)
      .catch((error: unknown) => error)
    expect(unknown).toBeInstanceOf(HttpRequestError)
    expect((unknown as Error).message).toBe('not-a-source: unknown HTTP source')
  })

  test('a pool error goes to the logger without the database URL', async () => {
    const url = await closedDatabaseUrl()
    const built = runtime(url)
    const pool = (built.db as unknown as { $client: pg.Pool }).$client
    pool.emit('error', new Error(`cannot reach ${url}`))
    const logged = lines('database pool error')
    expect(logged).toEqual([
      expect.objectContaining({ level: 50, errorName: 'Error' }),
    ])
    expect(out.text()).not.toContain('tok-db-3')
    expect(out.text()).not.toContain(url)
  })

  test('a database that never answers falls back to memory before the client’s store guard fires', async () => {
    expect(FALLBACK_TIMEOUT_MS).toBeLessThan(STORE_GUARD_MS)
    const built = runtime(await hangingDatabaseUrl())
    expect(await fetchTwice(built)).toEqual(['miss', 'hit'])
    expect(source.seen).toHaveLength(1)
    expect(lines('http cache fallback')).toEqual([
      expect.objectContaining({ errorName: 'TimeoutError' }),
    ])
    expect(lines('http cache store error')).toEqual([])
  }, 10_000)

  test('close settles once the connect to a database that never answers has timed out', async () => {
    const built = runtime(
      await hangingDatabaseUrl(),
      testAdapters({ demo: source.base }),
      {
        dbConnectTimeoutMs: 200,
      },
    )
    expect(await fetchTwice(built)).toEqual(['miss', 'hit'])
    await built.close()
    expect(lines('database pool close timed out')).toEqual([])
  }, 5000)

  test('close stops waiting for the pool after the close timeout, with one warning', async () => {
    const built = runtime(
      await hangingDatabaseUrl(),
      testAdapters({ demo: source.base }),
      {
        dbConnectTimeoutMs: 60_000,
        dbCloseTimeoutMs: 100,
      },
    )
    await demoSources(built).fetch(demo(), 'list', {})
    await built.close()
    expect(lines('database pool close timed out')).toEqual([
      expect.objectContaining({ level: 40, timeoutMs: 100 }),
    ])
  }, 5000)

  test('the default database timeouts are 5 s', () => {
    expect([DB_CONNECT_TIMEOUT_MS, DB_CLOSE_TIMEOUT_MS]).toEqual([5000, 5000])
  })

  test('close closes the client before the pool', async () => {
    const built = runtime(await closedDatabaseUrl())
    const pool = (built.db as unknown as { $client: pg.Pool }).$client
    const closeHttp = vi.spyOn(built.http, 'close')
    const endPool = vi.spyOn(pool, 'end')
    await built.close()
    const [client] = closeHttp.mock.invocationCallOrder
    const [database] = endPool.mock.invocationCallOrder
    expect(client).toBeLessThan(database ?? 0)
  })

  test('the runtime builds a chat-scoped tool-trigger job control when DATABASE_URL is set, none without', async () => {
    const job = (name: string, chat: boolean) =>
      defineJob({
        name,
        description: name,
        data: z.object({}),
        ...(chat ? { chat: true as const } : {}),
        handler: () => null,
      })
    const jobs = createJobList([job('plain', false), job('chatty', true)])

    expect(runtime(undefined, undefined, { jobs }).jobs).toBeUndefined()
    const built = runtime(await closedDatabaseUrl(), undefined, { jobs })
    expect(built.jobs?.list().map(j => j.name)).toEqual(['chatty'])
    expect(await built.jobs?.start('plain', {}, null)).toEqual({
      refused: 'unknown_job',
      message: 'unknown job: plain',
    })
  })

  test('close stops the job control before the pool', async () => {
    const built = runtime(await closedDatabaseUrl())
    const pool = (built.db as unknown as { $client: pg.Pool }).$client
    const control = built.jobs
    if (control === undefined) throw new Error('no job control')
    const closeJobs = vi.spyOn(control, 'close')
    const endPool = vi.spyOn(pool, 'end')
    await built.close()
    const [jobs] = closeJobs.mock.invocationCallOrder
    const [database] = endPool.mock.invocationCallOrder
    expect(jobs).toBeLessThan(database ?? 0)
  })

  test('two adapters with one name throw before a pool is created', async () => {
    const Pool = vi.spyOn(pg, 'Pool')
    const url = await closedDatabaseUrl()
    expect(() =>
      createRuntime({
        config: {
          HTTP_CONTACT: CONTACT,
          HTTP_MAX_WAIT_MS: 30000,
          DATABASE_URL: url,
          HOSTED: false,
        },
        logger,
        adapters: (([first, second]) => [first, second, first])(
          testAdapters({ demo: source.base }),
        ),
      }),
    ).toThrow('two source adapters are named demo')
    expect(Pool).not.toHaveBeenCalled()
    runtime(url)
    expect(Pool).toHaveBeenCalledTimes(1)
  })

  test('sources is the bound fetch of the runtime’s own client', async () => {
    const built = runtime()
    const direct: Sources<'demo'> = createSources(built.http)
    await demoSources(built).fetch(demo(), 'list', {})
    const again = await direct.fetch(demo(), 'list', {})
    expect(again.cache).toBe('hit')
  })
})

describe('createRuntime: localOnly sources', () => {
  const local = () => ({ ...demo(), localOnly: true as const })

  function hostedRuntime(hosted: boolean): Runtime {
    const built = createRuntime({
      config: {
        HTTP_CONTACT: CONTACT,
        HTTP_MAX_WAIT_MS: 30000,
        DATABASE_URL: undefined,
        HOSTED: hosted,
      },
      logger,
      adapters: [local()],
    })
    opened.push(built)
    return built
  }

  test('a hosted runtime refuses a localOnly source through its sources', async () => {
    const built = hostedRuntime(true)
    const error: unknown = await built.sources
      .fetch(local(), 'list', {})
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(SourceRefusedError)
    expect(source.seen).toEqual([])
  })

  test('a hosted runtime’s client does not know a localOnly source', async () => {
    const built = hostedRuntime(true)
    const error: unknown = await built.http
      .get('demo', `${source.base}/list`)
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(HttpRequestError)
    expect((error as Error).message).toBe('demo: unknown HTTP source')
    expect(source.seen).toEqual([])
  })

  test('a local runtime fetches a localOnly source', async () => {
    const built = hostedRuntime(false)
    const result = await built.sources.fetch(local(), 'list', {})
    expect(result.data).toEqual([{ id: 'a' }])
    expect(source.seen).toHaveLength(1)
  })
})

describe('closeAll', () => {
  test('runs every closer and rethrows the first error', async () => {
    const ran: number[] = []
    const first = new Error('second closer failed')
    await expect(
      closeAll([
        () => {
          ran.push(1)
          return Promise.resolve()
        },
        () => {
          ran.push(2)
          return Promise.reject(first)
        },
        () => {
          ran.push(3)
          return Promise.reject(new Error('third closer failed'))
        },
      ]),
    ).rejects.toBe(first)
    expect(ran).toEqual([1, 2, 3])
  })

  test('the pool is closed even when the client’s close throws', async () => {
    const built = runtime(await closedDatabaseUrl())
    const pool = (built.db as unknown as { $client: pg.Pool }).$client
    const end = vi.spyOn(pool, 'end')
    const failed = new Error('client close failed')
    vi.spyOn(built.http, 'close').mockRejectedValueOnce(failed)
    await expect(built.close()).rejects.toBe(failed)
    expect(end).toHaveBeenCalledTimes(1)
    opened.pop()
  })
})

describe('closeOnFailure', () => {
  function counted() {
    const state = { closed: 0 }
    const close = () => {
      state.closed += 1
      return Promise.resolve()
    }
    return { state, runtime: { close } }
  }

  test('a run that returns code 0 leaves the runtime open', async () => {
    const { state, runtime: fake } = counted()
    const result = await closeOnFailure(fake, () =>
      Promise.resolve({ code: 0 }),
    )
    expect(result).toEqual({ code: 0 })
    expect(state.closed).toBe(0)
  })

  test('a run that returns code 1 closes the runtime once', async () => {
    const { state, runtime: fake } = counted()
    const result = await closeOnFailure(fake, () =>
      Promise.resolve({ code: 1 }),
    )
    expect(result).toEqual({ code: 1 })
    expect(state.closed).toBe(1)
  })

  test('a run that throws wins over a close that fails too', async () => {
    const failed = new Error('run failed')
    const close = vi.fn(() => Promise.reject(new Error('close failed')))
    await expect(
      closeOnFailure({ close }, () => Promise.reject(failed)),
    ).rejects.toBe(failed)
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('a run that throws closes the runtime once and rethrows', async () => {
    const { state, runtime: fake } = counted()
    const failed = new Error('run failed')
    await expect(
      closeOnFailure(fake, () => Promise.reject(failed)),
    ).rejects.toBe(failed)
    expect(state.closed).toBe(1)
  })
})

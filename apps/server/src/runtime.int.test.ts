import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { migrateDatabase } from '@poe2/db'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  queryDatabase,
  type ScratchDatabase,
} from '@poe2/db/testing'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/client'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest'
import type { RuntimeOptions } from './runtime.ts'
import { start, type StartResult } from './start.ts'
import { closed, collect, waitForLine } from './test-process.ts'
import { startSourceServer, type SourceServer } from './test-source-server.ts'
import { testRegistry, testRuntime } from './test-tools.ts'

type Started = Extract<StartResult, { code: 0 }> & { port: number }

let database: ScratchDatabase
let url: string
let root: string
let source: SourceServer
let logs: Capture
let running: Started[]
let unmigrated: ScratchDatabase[]
let children: ChildProcess[]

async function cachedUrls(databaseUrl: string): Promise<string[]> {
  const rows = await queryDatabase<{ url: string }>(
    databaseUrl,
    'select url from http_cache where url like $1 order by url',
    [`${source.base}%`],
  )
  return rows.map(row => row.url)
}

function clearCache(): Promise<unknown> {
  return queryDatabase(url, 'delete from http_cache where url like $1', [
    `${source.base}%`,
  ])
}

beforeAll(async () => {
  database = await createScratchDatabase()
  url = database.url
  await migrateDatabase(url)
}, 60_000)

afterAll(async () => {
  await database.drop()
}, DROP_DATABASE_MS)

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-runtime-int-')))
  source = await startSourceServer()
  logs = capture()
  running = []
  unmigrated = []
  children = []
  await clearCache()
})

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
  try {
    for (const server of running) await server.close()
    await clearCache()
  } finally {
    for (const scratch of unmigrated) await scratch.drop()
    await source.close()
    rmSync(root, { recursive: true, force: true })
  }
}, DROP_DATABASE_MS)

async function serve(
  database: string,
  runtimeOverrides: Partial<RuntimeOptions> = {},
): Promise<Started> {
  const errors: string[] = []
  const result = await start({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: 'dev@example.com',
      DATABASE_URL: database,
    },
    mode: 'http',
    root,
    destination: logs.stream,
    stderr: message => errors.push(message),
    registry: testRegistry,
    createRuntime: runtimeOptions =>
      testRuntime(
        { ...runtimeOptions, ...runtimeOverrides },
        { demo: source.base },
      ),
  })
  if (result.code !== 0 || result.port === undefined) {
    throw new Error(`server did not start: ${errors.join('\n')}`)
  }
  const started = { ...result, port: result.port }
  running.push(started)
  return started
}

async function call(server: Started, tool: string, input: object) {
  const response = await fetch(
    `http://127.0.0.1:${String(server.port)}/tools/${tool}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  return {
    status: response.status,
    body: (await response.json()) as { result?: Record<string, unknown> },
  }
}

const lines = (msg: string) => logs.lines().filter(line => line.msg === msg)

describe('the runtime with a database', () => {
  test('with DATABASE_URL two calls make one request and one http_cache row, and a second server answers from Postgres with no request', async () => {
    const first = await serve(url)
    expect(lines('started')).toEqual([
      expect.objectContaining({ cache: 'postgres' }),
    ])
    const miss = await call(first, 'fetch-demo', { base: source.base })
    const hit = await call(first, 'fetch-demo', { base: source.base })
    expect([miss.body.result?.cache, hit.body.result?.cache]).toEqual([
      'miss',
      'hit',
    ])
    expect(source.seen).toHaveLength(1)
    expect(await cachedUrls(url)).toEqual([`${source.base}/list`])

    const second = await serve(url)
    const fromPostgres = await call(second, 'fetch-demo', {
      base: source.base,
    })
    expect(fromPostgres.body.result).toEqual({
      data: [{ id: 'a' }],
      cache: 'hit',
    })
    expect(source.seen).toHaveLength(1)
    expect(lines('http cache fallback')).toEqual([])
  })

  test('a tool whose query hangs answers Tool failed inside the bound and the next database tool works', async () => {
    const server = await serve(url, { dbStatementTimeoutMs: 300 })
    const startedAt = performance.now()
    const hung = await call(server, 'db-sleep', { seconds: 2 })
    const ms = performance.now() - startedAt
    expect(hung.status).toBe(500)
    expect(hung.body).toEqual({
      error: 'tool_failed',
      requestId: expect.any(String) as string,
    })
    expect(ms).toBeGreaterThanOrEqual(295)
    expect(ms).toBeLessThan(2000)
    expect(lines('tool failed')).toEqual([
      expect.objectContaining({
        err: expect.objectContaining({
          message: expect.stringContaining(
            'canceling statement due to statement timeout',
          ) as string,
        }) as unknown,
      }),
    ])
    const next = await call(server, 'db-now', {})
    expect(next.status).toBe(200)
  })

  test('the server’s connections carry the 15 s statement timeout', async () => {
    const server = await serve(url)
    const reply = await call(server, 'db-setting', {})
    expect(reply.body.result).toEqual({ statementTimeout: '15s' })
  })

  test('a tool runs a query through ctx.db', async () => {
    const server = await serve(url)
    const reply = await call(server, 'db-now', {})
    expect(reply.status).toBe(200)
    expect(reply.body.result?.now).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
  })

  test('a database without the http_cache table falls back to memory, and uses Postgres once it is migrated', async () => {
    const scratch = await createScratchDatabase()
    unmigrated.push(scratch)
    const scratchUrl = scratch.url

    const server = await serve(scratchUrl)
    const miss = await call(server, 'fetch-demo', { base: source.base })
    const hit = await call(server, 'fetch-demo', { base: source.base })
    expect([miss.body.result?.cache, hit.body.result?.cache]).toEqual([
      'miss',
      'hit',
    ])
    expect(source.seen).toHaveLength(1)
    expect(lines('http cache fallback')).toEqual([
      expect.objectContaining({ op: 'get', errorCode: '42P01' }),
    ])
    expect(lines('http cache store recovered')).toEqual([])

    await migrateDatabase(scratchUrl)
    const after = await call(server, 'fetch-demo', {
      base: source.base,
      endpoint: 'slow',
    })
    expect(after.body.result?.cache).toBe('miss')
    expect(lines('http cache store recovered')).toHaveLength(1)
    expect(lines('http cache fallback')).toHaveLength(1)
    expect(await cachedUrls(scratchUrl)).toEqual([`${source.base}/slow`])
  }, 30_000)
})

describe('the stdio server with a database', { timeout: 30_000 }, () => {
  const repoRoot = findRepoRoot()
  if (repoRoot === undefined) throw new Error('repo root not found')
  const testEntry = join(repoRoot, 'apps', 'server', 'src', 'test-stdio.ts')

  function rpc(id: number | undefined, method: string, params: object = {}) {
    const message = { jsonrpc: '2.0', method, params }
    return `${JSON.stringify(id === undefined ? message : { ...message, id })}\n`
  }

  test('exits 0 within 3 s when stdin closes after a tool used the database', async () => {
    const envFile = join(root, 'test.env')
    writeFileSync(envFile, '')
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value
    }
    const origins = [`--demo=${source.base}`, `--demo2=${source.base}`]
    const child = spawn(process.execPath, [testEntry, ...origins], {
      cwd: repoRoot,
      env: {
        ...env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        ENV_FILE: envFile,
        HTTP_CONTACT: 'dev@example.com',
        DATABASE_URL: url,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.push(child)
    const stdout = collect(child.stdout)
    const stderr = collect(child.stderr)
    const exit = closed(child, 10_000)
    child.stdin.write(
      rpc(1, 'initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'raw', version: '0' },
      }) +
        rpc(undefined, 'notifications/initialized') +
        rpc(2, 'tools/call', { name: 'db-now', arguments: {} }) +
        rpc(3, 'tools/call', {
          name: 'fetch-demo',
          arguments: { base: source.base },
        }),
    )
    await waitForLine(child, stdout, line => line.includes('"id":2'))
    await waitForLine(child, stdout, line => line.includes('"id":3'))
    const endedAt = Date.now()
    child.stdin.end()
    expect(await exit).toBe(0)
    expect(Date.now() - endedAt).toBeLessThan(3000)

    const answers = stdout.lines().map(
      line =>
        JSON.parse(line) as {
          id?: number
          result?: { isError?: boolean; structuredContent?: { now?: string } }
        },
    )
    const dbNow = answers.find(answer => answer.id === 2)?.result
    expect(dbNow?.isError).toBeFalsy()
    expect(dbNow?.structuredContent?.now).toMatch(/^\d{4}-\d{2}-\d{2} /)
    expect(answers.find(answer => answer.id === 3)?.result?.isError).toBeFalsy()
    expect(source.seen).toHaveLength(1)
    expect(
      stderr.lines().filter(line => line === 'runtime closed'),
    ).toHaveLength(1)
  })
})

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { appVersion } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createRuntime, type RuntimeOptions } from './runtime.ts'
import { start, type StartOptions, type StartResult } from './start.ts'
import {
  closedPortUrl,
  startSourceServer,
  type SourceServer,
} from './test-source-server.ts'
import { testAdapter, testRegistry, testRuntime } from './test-tools.ts'

const CLOSED_PORT_TIMEOUT = 15_000
const CONTACT = 'dev@example.com'

type Started = Extract<StartResult, { code: 0 }> & { port: number }

let root: string
let source: SourceServer
let logs: Capture
let errors: string[]
let running: Started[]

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'poe2-wiring-')))
  source = await startSourceServer()
  logs = capture()
  errors = []
  running = []
})

afterEach(async () => {
  for (const server of running) await server.close()
  await source.close()
  rmSync(root, { recursive: true, force: true })
})

function pinnedRuntime(runtimeOptions: RuntimeOptions) {
  return testRuntime(runtimeOptions, { demo: source.base })
}

function options(
  env: Record<string, string> = {},
  overrides: Partial<StartOptions> = {},
): StartOptions {
  return {
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      HTTP_PORT: '0',
      HTTP_CONTACT: CONTACT,
      ...env,
    },
    mode: 'http',
    root,
    destination: logs.stream,
    stderr: message => errors.push(message),
    registry: testRegistry,
    createRuntime: pinnedRuntime,
    ...overrides,
  }
}

async function serve(
  env: Record<string, string> = {},
  overrides: Partial<StartOptions> = {},
): Promise<Started> {
  const result = await start(options(env, overrides))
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
  return { status: response.status, body: (await response.json()) as unknown }
}

async function mcpCall(server: Started, name: string, input: object) {
  const client = new Client({ name: 'test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(server.port)}/mcp`),
    ),
  )
  try {
    return await client.callTool({ name, arguments: { ...input } })
  } finally {
    await client.close()
  }
}

const lines = (msg: string) => logs.lines().filter(line => line.msg === msg)

/** A createRuntime that counts how often the runtime it built was closed. */
function counting(
  build: (o: RuntimeOptions) => ReturnType<typeof createRuntime>,
) {
  const state = { built: 0, closed: 0, onClose: () => Promise.resolve() }
  const createCounted: typeof createRuntime = runtimeOptions => {
    state.built += 1
    const runtime = build(runtimeOptions)
    return {
      ...runtime,
      close: async () => {
        state.closed += 1
        await state.onClose()
        await runtime.close()
      },
    }
  }
  return { state, createCounted }
}

async function refuses(port: number): Promise<boolean> {
  return fetch(`http://127.0.0.1:${String(port)}/tools`).then(
    () => false,
    () => true,
  )
}

describe('a tool reaches a source through the runtime', () => {
  test('without DATABASE_URL two calls to one endpoint make one request and the second is a hit', async () => {
    const server = await serve()
    const first = await call(server, 'fetch-demo', { base: source.base })
    const second = await call(server, 'fetch-demo', { base: source.base })
    expect(first).toEqual({
      status: 200,
      body: { result: { data: [{ id: 'a' }], cache: 'miss' } },
    })
    expect(second).toEqual({
      status: 200,
      body: { result: { data: [{ id: 'a' }], cache: 'hit' } },
    })
    expect(source.seen).toHaveLength(1)
    expect(source.seen[0]?.userAgent).toBe(
      `poe2-copilot/${appVersion()} (contact: ${CONTACT})`,
    )
    expect(lines('started')).toEqual([
      expect.objectContaining({ cache: 'memory' }),
    ])
  })

  test('a tool reaches the source over MCP HTTP', async () => {
    const server = await serve()
    const result = await mcpCall(server, 'fetch-demo', { base: source.base })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toEqual({
      data: [{ id: 'a' }],
      cache: 'miss',
    })
    const again = await call(server, 'fetch-demo', { base: source.base })
    expect(again.body).toMatchObject({ result: { cache: 'hit' } })
    expect(source.seen).toHaveLength(1)
  })

  test('a POST endpoint is sent on every call and never cached', async () => {
    const server = await serve()
    const input = { base: source.base, q: 'boots' }
    const first = await call(server, 'post-demo', input)
    const second = await call(server, 'post-demo', input)
    for (const reply of [first, second]) {
      expect(reply).toEqual({
        status: 200,
        body: { result: { data: { ids: ['a'] }, cache: 'bypass' } },
      })
    }
    expect(source.seen.map(request => [request.method, request.body])).toEqual([
      ['POST', '{"query":"boots"}'],
      ['POST', '{"query":"boots"}'],
    ])
  })

  test('two adapters in the list are both reachable from a tool', async () => {
    const server = await serve()
    for (const name of ['demo', 'demo2']) {
      const reply = await call(server, 'fetch-demo', {
        base: source.base,
        source: name,
      })
      expect(reply.body).toEqual({
        result: { data: [{ id: 'a' }], cache: 'miss' },
      })
    }
    expect(source.seen).toHaveLength(2)
  })

  test('two adapters with one name stop the start with exit code 1', async () => {
    const demo = testAdapter('demo', source.base)
    const { state, createCounted } = counting(runtimeOptions =>
      createRuntime({ ...runtimeOptions, adapters: [demo, demo] }),
    )
    const result = await start(options({}, { createRuntime: createCounted }))
    expect(result).toEqual({ code: 1 })
    expect(errors.join('\n')).toContain('two source adapters are named demo')
    expect(state).toMatchObject({ built: 1, closed: 0 })
    expect(logs.text()).toBe('')
  })

  test('a database tool without a database answers 422 with a safe message and logs no stack', async () => {
    const server = await serve()
    const message =
      'This tool needs the database, and this server has none (DATABASE_URL is not set)'
    expect(await call(server, 'db-now', {})).toEqual({
      status: 422,
      body: { error: 'tool_error', message },
    })
    const result = await mcpCall(server, 'db-now', {})
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: message }])
    expect(logs.lines().filter(line => line.level === 50)).toEqual([])
    expect(logs.text()).not.toContain('stack')
  })

  test(
    'with a database that is down the second call is still a hit, with one warning',
    async () => {
      const url = new URL(await closedPortUrl('postgres'))
      url.username = 'u'
      url.password = 'tok-db-3'
      url.pathname = '/db'
      const server = await serve({ DATABASE_URL: url.href })
      expect(lines('started')).toEqual([
        expect.objectContaining({ cache: 'postgres' }),
      ])
      const first = await call(server, 'fetch-demo', { base: source.base })
      const second = await call(server, 'fetch-demo', { base: source.base })
      expect(first.body).toMatchObject({ result: { cache: 'miss' } })
      expect(second.body).toMatchObject({ result: { cache: 'hit' } })
      expect(source.seen).toHaveLength(1)
      expect(lines('http cache fallback')).toHaveLength(1)
      expect(logs.text()).not.toContain('tok-db-3')
    },
    CLOSED_PORT_TIMEOUT,
  )

  test(
    'a source on a closed port answers could not be reached, and the next call works',
    async () => {
      const closed = await closedPortUrl()
      const server = await serve(
        {},
        {
          createRuntime: runtimeOptions =>
            testRuntime(runtimeOptions, { demo: source.base, demo2: closed }),
        },
      )
      const down = await call(server, 'post-demo', {
        base: closed,
        source: 'demo2',
      })
      expect(down).toEqual({
        status: 422,
        body: { error: 'tool_error', message: 'demo2 could not be reached' },
      })
      expect(lines('tool source error')).toEqual([
        expect.objectContaining({ code: 'POE2_HTTP_NETWORK', source: 'demo2' }),
      ])
      const up = await call(server, 'fetch-demo', { base: source.base })
      expect(up.status).toBe(200)
    },
    CLOSED_PORT_TIMEOUT,
  )

  test('a tool aimed at another server answers Tool failed and that server sees no request, and the next call to the pinned server works', async () => {
    const other = await startSourceServer()
    try {
      const server = await serve()
      const refused = await call(server, 'fetch-demo', { base: other.base })
      expect(refused.status).toBe(500)
      expect(refused.body).toEqual({
        error: 'tool_failed',
        requestId: expect.any(String) as string,
      })
      expect(other.seen).toEqual([])
      expect(source.seen).toEqual([])
      const failed = lines('tool failed')
      expect(failed).toEqual([
        expect.objectContaining({
          level: 50,
          err: expect.objectContaining({
            code: 'POE2_HTTP_ORIGIN',
            source: 'demo',
            origin: source.base,
          }) as unknown,
        }),
      ])
      expect(lines('tool source error')).toEqual([])
      expect(logs.text()).not.toContain(other.base)

      const next = await call(server, 'fetch-demo', { base: source.base })
      expect(next).toEqual({
        status: 200,
        body: { result: { data: [{ id: 'a' }], cache: 'miss' } },
      })
      expect(other.seen).toEqual([])
    } finally {
      await other.close()
    }
  })
})

describe('the runtime’s lifetime in start()', () => {
  test('a taken port closes the runtime once and returns 1', async () => {
    const taken = createServer()
    await new Promise<void>(resolve => taken.listen(0, '127.0.0.1', resolve))
    const { port } = taken.address() as AddressInfo
    const { state, createCounted } = counting(pinnedRuntime)
    try {
      const result = await start(
        options({ HTTP_PORT: String(port) }, { createRuntime: createCounted }),
      )
      expect(result).toEqual({ code: 1 })
      expect(errors).toEqual([`HTTP_PORT ${String(port)} is already in use`])
      expect(state).toMatchObject({ built: 1, closed: 1 })
    } finally {
      await new Promise(resolve => taken.close(resolve))
    }
  })

  test('a started line that cannot be written closes the runtime once', async () => {
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const { port } = probe.address() as AddressInfo
    await new Promise(resolve => probe.close(resolve))
    const { state, createCounted } = counting(pinnedRuntime)
    const result = await start(
      options(
        { HTTP_PORT: String(port) },
        {
          createRuntime: createCounted,
          destination: new Writable({
            write() {
              throw new Error('log sink down')
            },
          }),
        },
      ),
    )
    expect(result).toEqual({ code: 1 })
    expect(state).toMatchObject({ built: 1, closed: 1 })
    expect(await refuses(port)).toBe(true)
  })

  test('close stops the server, then closes the runtime once', async () => {
    const { state, createCounted } = counting(pinnedRuntime)
    const server = await serve({}, { createRuntime: createCounted })
    await call(server, 'fetch-demo', { base: source.base })
    const stoppedFirst: boolean[] = []
    state.onClose = async () => {
      stoppedFirst.push(await refuses(server.port))
    }
    await Promise.all([server.close(), server.close()])
    await server.close()
    expect(stoppedFirst).toEqual([true])
    expect(state).toMatchObject({ built: 1, closed: 1 })
    expect(await refuses(server.port)).toBe(true)
  })

  test('start gives createRuntime the config, the logger and the redactor, and leaves the adapter list to it', async () => {
    const seen: RuntimeOptions[] = []
    await serve(
      {},
      {
        createRuntime: runtimeOptions => {
          seen.push(runtimeOptions)
          return pinnedRuntime(runtimeOptions)
        },
      },
    )
    expect(seen.map(each => Object.keys(each).sort())).toEqual([
      ['config', 'logger', 'redactor'],
    ])
  })

  test('a config error builds no runtime', async () => {
    const { state, createCounted } = counting(pinnedRuntime)
    const result = await start(
      options({ LOG_LEVEL: 'nope' }, { createRuntime: createCounted }),
    )
    expect(result).toEqual({ code: 1 })
    expect(state).toMatchObject({ built: 0, closed: 0 })
  })
})

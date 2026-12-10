import { createLogger, type Logger } from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Db } from '@poe2/db'
import type { JobControl } from '@poe2/jobs'
import {
  createRegistry,
  defineTool,
  type Registry,
  type ToolContext,
  type ToolMeta,
  type ToolUser,
} from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { z } from 'zod'
import { runTool, type ToolRuntime, type Transport } from './run-tool.ts'
import {
  SECRET_DETAIL,
  SOURCE_FAILURES,
  SOURCE_TOKENS,
  testRegistry,
  type SourceFailure,
} from './test-tools.ts'

const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}

let out: Capture
let logger: Logger

beforeEach(() => {
  out = capture()
  logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
})

function run(
  name: string,
  input: unknown,
  transport: Transport = 'http',
  registry: Registry = testRegistry,
  runtime: ToolRuntime = noRuntime,
) {
  return runTool(registry, name, input, { logger, transport, runtime })
}

const CALL_KEYS = [
  'durationMs',
  'hostname',
  'level',
  'msg',
  'ok',
  'pid',
  'requestId',
  'time',
  'tool',
  'transport',
]

function callLines() {
  return out.lines().filter(line => line.msg === 'tool call')
}

function expectOneCallLine(ok: boolean) {
  const lines = callLines()
  expect(lines).toHaveLength(1)
  expect(Object.keys(lines[0] ?? {}).sort()).toEqual(CALL_KEYS)
  expect(lines[0]?.ok).toBe(ok)
}

describe('runTool', () => {
  test('logs one tool call line with tool, transport, durationMs, ok and requestId', async () => {
    const outcome = await run('ping', { message: 'hi' }, 'mcp-http')
    expect(outcome.kind).toBe('ok')
    const lines = out.lines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      level: 30,
      msg: 'tool call',
      tool: 'ping',
      transport: 'mcp-http',
      ok: true,
      requestId: outcome.requestId,
    })
    expect(lines[0]?.durationMs).toBeGreaterThanOrEqual(0)
    expectOneCallLine(true)
    expect(outcome.requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('never logs the input or the result', async () => {
    const outcome = await run('ping', { message: 'SENTINEL-in-9f' })
    expect(outcome).toMatchObject({
      kind: 'ok',
      value: { message: 'SENTINEL-in-9f' },
    })
    expect(out.text()).not.toContain('SENTINEL-in-9f')
  })

  test('logs ok false for invalid input, without the input', async () => {
    const outcome = await run('ping', { message: 5, note: 'SENTINEL-bad-3' })
    expect(outcome.kind).toBe('invalid_input')
    expectOneCallLine(false)
    expect(out.text()).not.toContain('SENTINEL-bad-3')
  })

  test('logs an unknown tool once with its name', async () => {
    const outcome = await run('nope', {})
    expect(outcome.kind).toBe('unknown_tool')
    expectOneCallLine(false)
    expect(callLines()[0]?.tool).toBe('nope')
  })

  test('caps the logged name of an unknown tool at 128 characters', async () => {
    await run('x'.repeat(10_000), {})
    const [line] = callLines()
    expect(line?.tool).toBe('x'.repeat(128))
  })

  test('returns a ToolError message without an error line', async () => {
    const outcome = await run('fails', {})
    expect(outcome).toMatchObject({
      kind: 'tool_error',
      message: 'unknown item',
    })
    expect(out.lines()).toHaveLength(1)
    expectOneCallLine(false)
  })

  test('logs the stack of an unexpected error and hides its message', async () => {
    const outcome = await run('crashes', {})
    expect(outcome).toEqual({ kind: 'failed', requestId: outcome.requestId })
    expect(JSON.stringify(outcome)).not.toContain('secret-detail-7')
    const error = out.lines().find(line => line.level === 50)
    expect(error).toMatchObject({
      msg: 'tool failed',
      tool: 'crashes',
      requestId: outcome.requestId,
      err: { message: SECRET_DETAIL },
    })
    expect(error).toHaveProperty('err.stack', expect.stringContaining('Error:'))
    expectOneCallLine(false)
  })

  test.each([
    ['undefined', null],
    ['date', '2026-01-02T03:04:05.000Z'],
  ])('turns a %s result into JSON', async (kind, value) => {
    expect(await run('returns', { kind })).toMatchObject({ kind: 'ok', value })
  })

  test('fails on a result JSON cannot hold', async () => {
    const outcome = await run('returns', { kind: 'bigint' })
    expect(outcome.kind).toBe('failed')
    expect(out.lines().filter(line => line.level === 50)).toHaveLength(1)
    expectOneCallLine(false)
  })

  test('gives each concurrent call its own requestId', async () => {
    const [a, b] = await Promise.all([
      run('returns', { kind: 'echo' }),
      run('returns', { kind: 'echo' }),
    ])
    expect(a.requestId).not.toBe(b.requestId)
    expect(a).toMatchObject({ value: { requestId: a.requestId } })
    expect(b).toMatchObject({ value: { requestId: b.requestId } })
    expect(
      callLines()
        .map(line => line.requestId)
        .sort(),
    ).toEqual([a.requestId, b.requestId].sort())
  })
})

describe('runTool: the context a handler gets', () => {
  test('a tool gets ctx.sources, ctx.db and ctx.jobs from the runtime', async () => {
    const received: ToolContext[] = []
    const registry = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 'captures',
        description: 'Keeps its context.',
        input: z.object({}),
        handler: (_input, ctx) => {
          received.push(ctx)
          return null
        },
      }),
    ])
    const runtime: ToolRuntime = {
      sources: {
        fetch: () => Promise.reject(new Error('unused')),
        fetchRaw: () => Promise.reject(new Error('unused')),
        parse: () => {
          throw new Error('unused')
        },
      },
      db: Symbol('db') as unknown as Db,
      jobs: Symbol('jobs') as unknown as JobControl,
    }
    const outcome = await run('captures', {}, 'http', registry, runtime)
    expect(outcome.kind).toBe('ok')
    expect(received).toHaveLength(1)
    expect(received[0]?.sources).toBe(runtime.sources)
    expect(received[0]?.db).toBe(runtime.db)
    expect(received[0]?.jobs).toBe(runtime.jobs)
    expect(received[0]?.requestId).toBe(outcome.requestId)
    expect(Object.keys(received[0] ?? {}).sort()).toEqual([
      'db',
      'jobs',
      'logger',
      'requestId',
      'settings',
      'sources',
    ])
  })
})

describe('runTool: user, signal, surface and role', () => {
  const received: ToolContext[] = []
  const seen = vi.fn()
  const tool = (name: string, meta: Partial<ToolMeta>) =>
    defineTool({
      output: z.unknown(),
      name,
      description: name,
      input: z.object({ n: z.number() }),
      ...meta,
      handler: (_input, ctx) => {
        seen()
        received.push(ctx)
        return null
      },
    })
  const registry = createRegistry([
    tool('open', {}),
    tool('admin_only', { role: 'admin', offeredIn: ['mcp'] }),
    tool('chat_only', { offeredIn: ['chat'] }),
  ])
  const member = { id: 'u-1', role: 'member' } as const
  const admin = { id: 'u-2', role: 'admin' } as const

  function runAs(
    name: string,
    input: unknown,
    transport: Transport,
    extra: {
      user?: ToolUser
      signal?: AbortSignal
      conversationId?: string
      runtime?: ToolRuntime
    } = {},
  ) {
    return runTool(registry, name, input, {
      logger,
      transport,
      runtime: noRuntime,
      ...extra,
    })
  }

  test('hands the conversation id and the runtime settings to the handler context', async () => {
    await runAs('open', { n: 1 }, 'chat', {
      user: member,
      conversationId: 'c-1',
      runtime: { ...noRuntime, settings: { memoryMaxEntries: 3 } },
    })
    expect(received[0]?.conversationId).toBe('c-1')
    expect(received[0]?.settings).toEqual({ memoryMaxEntries: 3 })
  })

  test('a runtime without settings gives the default memory limit, never none', async () => {
    await runAs('open', { n: 1 }, 'chat', { user: member })
    expect(received[0]?.settings).toEqual({ memoryMaxEntries: 20 })
    expect(Object.keys(received[0] ?? {})).not.toContain('conversationId')
  })

  beforeEach(() => {
    received.length = 0
    seen.mockClear()
  })

  test('logs the chat transport', async () => {
    await runAs('open', { n: 1 }, 'chat', { user: member })
    expect(callLines()[0]?.transport).toBe('chat')
  })

  test("passes the user and the signal to the handler's context", async () => {
    const signal = new AbortController().signal
    await runAs('open', { n: 1 }, 'chat', { user: member, signal })
    expect(received[0]?.user).toBe(member)
    expect(received[0]?.signal).toBe(signal)
  })

  test('a call with neither user nor signal gives a context with neither key', async () => {
    await runAs('open', { n: 1 }, 'http')
    expect(Object.keys(received[0] ?? {})).not.toContain('user')
    expect(Object.keys(received[0] ?? {})).not.toContain('signal')
  })

  test('a member cannot run an admin tool', async () => {
    const outcome = await runAs('admin_only', { n: 1 }, 'http', {
      user: member,
    })
    expect(outcome).toMatchObject({
      kind: 'tool_error',
      message: 'This tool needs the admin role',
    })
    expect(seen).not.toHaveBeenCalled()
    expect(out.lines().filter(line => line.level === 50)).toEqual([])
  })

  test('an admin runs an admin tool, and so does a caller with no user', async () => {
    expect(
      (await runAs('admin_only', { n: 1 }, 'http', { user: admin })).kind,
    ).toBe('ok')
    expect((await runAs('admin_only', { n: 1 }, 'mcp-stdio')).kind).toBe('ok')
    expect(seen).toHaveBeenCalledTimes(2)
  })

  test('a member runs a member tool', async () => {
    expect((await runAs('open', { n: 1 }, 'http', { user: member })).kind).toBe(
      'ok',
    )
  })

  test('the chat transport does not run a tool it does not offer', async () => {
    const outcome = await runAs('admin_only', { n: 1 }, 'chat', { user: admin })
    expect(outcome.kind).toBe('unknown_tool')
    expect(seen).not.toHaveBeenCalled()
  })

  test.each(['http', 'mcp-http', 'mcp-stdio'] as const)(
    'the %s transport does not run a chat-only tool, with or without a user',
    async transport => {
      expect((await runAs('chat_only', { n: 1 }, transport)).kind).toBe(
        'unknown_tool',
      )
      expect(
        (await runAs('chat_only', { n: 1 }, transport, { user: admin })).kind,
      ).toBe('unknown_tool')
      expect(seen).not.toHaveBeenCalled()
    },
  )

  test('the chat transport with no user is refused', async () => {
    const outcome = await runAs('open', { n: 1 }, 'chat')
    expect(outcome).toMatchObject({
      kind: 'tool_error',
      message: 'The chat needs a signed-in user',
    })
    expect(seen).not.toHaveBeenCalled()
  })

  test('an unknown tool stays unknown for a member', async () => {
    expect((await runAs('nope', {}, 'http', { user: member })).kind).toBe(
      'unknown_tool',
    )
  })

  test('a member with invalid input on an admin tool gets the role refusal, not the schema', async () => {
    const outcome = await runAs('admin_only', { n: 'x' }, 'http', {
      user: member,
    })
    expect(outcome).toMatchObject({ kind: 'tool_error' })
  })

  test('a user the model puts in the input does not reach the context', async () => {
    await runAs('open', { n: 1, user: { id: 'evil', role: 'admin' } }, 'chat', {
      user: member,
    })
    expect(received[0]?.user).toBe(member)
  })
})

describe('runTool: source failures', () => {
  const kinds = Object.keys(SOURCE_FAILURES) as SourceFailure[]

  test.each(kinds)(
    'a %s failure becomes a tool_error with the table’s message',
    async kind => {
      const outcome = await run('throws-source', { kind })
      expect(outcome).toEqual({
        requestId: outcome.requestId,
        kind: 'tool_error',
        message: SOURCE_FAILURES[kind].message,
      })
      const warnings = out
        .lines()
        .filter(line => line.msg === 'tool source error')
      expect(warnings).toEqual([
        expect.objectContaining({
          level: 40,
          code: SOURCE_FAILURES[kind].code,
          source: 'demo',
          tool: 'throws-source',
        }),
      ])
      expect(warnings[0]).not.toHaveProperty('err')
      expect(out.lines().filter(line => line.level === 50)).toEqual([])
      const everything = `${JSON.stringify(outcome)} ${out.text()}`
      for (const token of SOURCE_TOKENS) expect(everything).not.toContain(token)
      expectOneCallLine(false)
    },
  )

  test('a status and an endpoint are logged when the error has them', async () => {
    await run('throws-source', { kind: 'response' })
    expect(
      out.lines().find(line => line.msg === 'tool source error'),
    ).toMatchObject({ status: 404, endpoint: 'list' })
  })

  test('a network code and a needed wait are logged when the error has them', async () => {
    await run('throws-source', { kind: 'network' })
    await run('throws-source', { kind: 'rate-limit' })
    expect(
      out.lines().filter(line => line.msg === 'tool source error'),
    ).toMatchObject([{ networkCode: 'ENOTFOUND' }, { neededMs: 61_500 }])
  })

  test('a handler’s own ToolError wins', async () => {
    const outcome = await run('catches-source', {})
    expect(outcome).toMatchObject({
      kind: 'tool_error',
      message: 'try again in a minute',
    })
    expect(out.text()).not.toContain('tool source error')
  })

  test.each(['request', 'params', 'error'])(
    'a %s error stays failed, with the stack logged',
    async kind => {
      const outcome = await run('throws-source', { kind })
      expect(outcome).toEqual({ requestId: outcome.requestId, kind: 'failed' })
      expect(out.lines()).toContainEqual(
        expect.objectContaining({
          level: 50,
          msg: 'tool failed',
          err: expect.objectContaining({
            stack: expect.any(String) as string,
          }) as object,
        }),
      )
      expect(out.text()).not.toContain('tool source error')
    },
  )

  test('the next call after a source failure succeeds', async () => {
    expect((await run('throws-source', { kind: 'network' })).kind).toBe(
      'tool_error',
    )
    expect((await run('ping', {})).kind).toBe('ok')
  })
})

describe('runTool: memory_save', () => {
  test('is unknown over /tools and MCP, even with a local user, and a job tool still runs', async () => {
    const { registry: real } = await import('@poe2/tools')
    const user: ToolUser = { id: 'local', role: 'admin' }
    for (const transport of ['http', 'mcp-stdio', 'mcp-http'] as const) {
      const outcome = await runTool(
        real,
        'memory_save',
        { text: 'a' },
        {
          logger,
          transport,
          runtime: noRuntime,
          user,
        },
      )
      expect(outcome.kind).toBe('unknown_tool')
    }
    const ping = await runTool(
      real,
      'ping',
      {},
      {
        logger,
        transport: 'http',
        runtime: noRuntime,
      },
    )
    expect(ping.kind).toBe('ok')
  })
})

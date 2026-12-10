import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { testToolContext } from '@poe2/tools/testing'
import { createRegistry, defineTool, registry } from '@poe2/tools'
import { asSchema } from 'ai'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { failureText } from '../outcome-text.ts'
import type { ToolRuntime } from '../run-tool.ts'
import { testChatRegistry } from '../test-tools.ts'
import { chatLimits } from './limits.ts'
import { loadConfig } from '@poe2/core'
import {
  ChatToolError,
  REPEAT_TEXT,
  chatToolSet,
  newToolState,
  type ToolState,
} from './tools.ts'

const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}

const defaults = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))

function setup(
  tools: Parameters<typeof createRegistry>[0] = [],
  overrides: Partial<typeof defaults> = {},
  signal?: AbortSignal,
  user: { id: string; role: 'admin' | 'member' } = { id: 'u1', role: 'member' },
) {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const state: ToolState = newToolState()
  const set = chatToolSet({
    registry: createRegistry(tools),
    runtime: noRuntime,
    logger,
    limits: { ...defaults, ...overrides },
    state,
    ...(signal && { signal }),
    user,
  })
  return { set, state, out }
}

async function call(
  set: ReturnType<typeof chatToolSet>,
  name: string,
  input: unknown,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  const execute = set[name]?.execute
  if (execute === undefined) throw new Error(`no tool ${name}`)
  return (await execute(input, {
    toolCallId: 'c1',
    messages: [],
    ...(abortSignal && { abortSignal }),
  } as never)) as unknown
}

function simple(name: string, extra: object = {}) {
  return defineTool({
    name,
    description: `The ${name} tool.`,
    input: z.object({ message: z.string().optional() }),
    output: z.unknown(),
    handler: () => ({ ok: true }),
    ...extra,
  })
}

describe('chatToolSet: the conversation', () => {
  test('passes the conversation id to the tool context', async () => {
    const seen: (string | undefined)[] = []
    const probe = defineTool({
      name: 'probe',
      description: 'Reads the context.',
      input: z.object({}),
      output: z.unknown(),
      handler: (_input, ctx) => {
        seen.push(ctx.conversationId)
        return { ok: true }
      },
    })
    const out = capture()
    const set = chatToolSet({
      registry: createRegistry([probe]),
      runtime: noRuntime,
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
      limits: defaults,
      state: newToolState(),
      user: { id: 'u1', role: 'member' },
      conversationId: 'c-1',
    })
    await call(set, 'probe', {})
    expect(seen).toEqual(['c-1'])
  })
})

describe('chatToolSet: the turn', () => {
  test('hands the latest user text and the results of earlier calls of the turn to the tool context', async () => {
    const seen: { userText: string | undefined; results: string[] }[] = []
    const lookup = defineTool({
      name: 'lookup',
      description: 'Returns a value.',
      input: z.object({}),
      output: z.unknown(),
      handler: () => ({ note: 'the build is perfect' }),
    })
    const probe = defineTool({
      name: 'probe',
      description: 'Reads the context.',
      input: z.object({}),
      output: z.unknown(),
      handler: (_input, ctx) => {
        seen.push({
          userText: ctx.turn?.userText,
          results: [...(ctx.turn?.toolTexts() ?? [])],
        })
        return { ok: true }
      },
    })
    const set = chatToolSet({
      registry: createRegistry([lookup, probe]),
      runtime: noRuntime,
      logger: createLogger(
        { level: 'silent', nodeEnv: 'test', secrets: {} },
        capture().stream,
      ),
      limits: defaults,
      state: newToolState(),
      user: { id: 'u1', role: 'member' },
      userText: 'remember I play melee',
    })
    await call(set, 'probe', {})
    await call(set, 'lookup', {})
    await call(set, 'probe', {})
    expect(seen).toEqual([
      { userText: 'remember I play melee', results: [] },
      {
        userText: 'remember I play melee',
        results: ['{"ok":true}', '{"note":"the build is perfect"}'],
      },
    ])
  })
})

describe('chatToolSet: the offered tools', () => {
  test('offers exactly the chat-offered tools, sorted by name', () => {
    const { set } = setup(testChatRegistry.list())
    const expected = testChatRegistry
      .offeredIn('chat')
      .map(tool => tool.name)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    expect(Object.keys(set)).toEqual(expected)
    expect(Object.keys(set)).toContain('chat-only')
  })

  test('sorts by code unit, not by locale', () => {
    const { set } = setup(['a_b', 'a-b', 'ab', 'a1'].map(name => simple(name)))
    expect(Object.keys(set)).toEqual(['a-b', 'a1', 'a_b', 'ab'])
  })

  test("hands the SDK the registry's JSON Schema, not the zod schema", () => {
    const { set } = setup(testChatRegistry.list())
    for (const tool of testChatRegistry.offeredIn('chat')) {
      const schema = set[tool.name]?.inputSchema
      expect(schema).toBeDefined()
      if (schema) {
        expect(asSchema(schema).jsonSchema).toEqual(tool.jsonSchema)
      }
    }
  })

  test('run_job, list_jobs and job_run_status are not offered', () => {
    const { set } = setup(registry.list())
    expect(Object.keys(set)).not.toContain('run_job')
    expect(Object.keys(set)).not.toContain('list_jobs')
    expect(Object.keys(set)).not.toContain('job_run_status')
    expect(Object.keys(set).length).toBeGreaterThan(0)
  })

  test("every offered name passes the model's naming rules", () => {
    const { set } = setup(registry.list())
    for (const name of Object.keys(set)) {
      expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    }
    const bad = setup([simple('a.b')])
    expect(Object.keys(bad.set)).toEqual(['a.b'])
    expect('a.b').not.toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
  })

  test('runs each tool through runTool with transport chat, the user and the stop signal', async () => {
    let seen: { user?: unknown; signal?: AbortSignal | undefined } = {}
    const probe = defineTool({
      name: 'probe',
      description: 'Records its context.',
      input: z.object({}),
      output: z.unknown(),
      handler: (_input, ctx) => {
        seen = { user: ctx.user, signal: ctx.signal }
        return { ok: true }
      },
    })
    const stop = new AbortController()
    const user = { id: 'u1', role: 'member' as const }
    const { set, out } = setup([probe], {}, stop.signal, user)
    expect(await call(set, 'probe', {})).toEqual({ ok: true })
    expect(seen.user).toEqual(user)
    expect(out.lines().some(line => line.transport === 'chat')).toBe(true)
    expect(seen.signal?.aborted).toBe(false)
    stop.abort()
    expect(seen.signal?.aborted).toBe(true)
  })
})

describe('chatToolSet: failures and repeats', () => {
  test('a tool error goes back as its safe message', async () => {
    const { set, state } = setup(testChatRegistry.list())
    await expect(call(set, 'fails', {})).rejects.toBeInstanceOf(ChatToolError)
    expect(state.failures).toHaveLength(1)
    expect(state.failures[0]?.tool).toBe('fails')
    expect(state.failures[0]?.message).not.toBe('')
  })

  test('invalid input goes back with the input problems', async () => {
    const strict = defineTool({
      name: 'strict',
      description: 'Needs two strings.',
      input: z.object({ a: z.string(), b: z.object({ c: z.string() }) }),
      output: z.unknown(),
      handler: () => ({ ok: true }),
    })
    const { set, state } = setup([strict])
    const outcome = await call(set, 'strict', { a: 5, b: {} }).catch(
      (error: unknown) => error,
    )
    expect(outcome).toBeInstanceOf(ChatToolError)
    const message = (outcome as ChatToolError).message
    expect(message).toMatch(/^Invalid input: /)
    expect(message).toContain('a: ')
    expect(message).toContain('b.c: ')
    const parsed = strict.input.safeParse({ a: 5, b: {} })
    expect(parsed.success).toBe(false)
    expect(message).toBe(
      failureText({
        requestId: 'x',
        kind: 'invalid_input',
        issues:
          parsed.error?.issues.map(({ path, message }) => ({
            path,
            message,
          })) ?? [],
      }),
    )
    expect(state.failures).toHaveLength(1)
  })

  test('a failed tool goes back with its request id', async () => {
    const { set, state } = setup(testChatRegistry.list())
    await expect(call(set, 'crashes', {})).rejects.toThrow(
      /^Tool failed \(requestId [0-9a-f-]{36}\)$/,
    )
    expect(state.failures[0]?.tool).toBe('crashes')
  })

  test("a source failure's text names the source", async () => {
    const { set, state } = setup(testChatRegistry.list())
    await expect(
      call(set, 'throws-source', { kind: 'status' }),
    ).rejects.toThrow(/^demo answered HTTP 503$/)
    expect(state.failures).toHaveLength(1)
  })

  test('a third identical call is not run and says so', async () => {
    let runs = 0
    const counted = defineTool({
      name: 'counted',
      description: 'Counts runs.',
      input: z.object({ q: z.string() }),
      output: z.unknown(),
      handler: () => {
        runs += 1
        return runs
      },
    })
    const { set, state } = setup([counted])
    await call(set, 'counted', { q: 'a' })
    await call(set, 'counted', { q: 'a' })
    await expect(call(set, 'counted', { q: 'a' })).rejects.toThrow(REPEAT_TEXT)
    expect(runs).toBe(2)
    expect(state.failures).toEqual([])
    await call(set, 'counted', { q: 'b' })
    expect(runs).toBe(3)
  })

  test('calls with the same fields in a different order count as the same call', async () => {
    let runs = 0
    const counted = defineTool({
      name: 'counted',
      description: 'Counts runs.',
      input: z.object({ a: z.string(), b: z.string() }),
      output: z.unknown(),
      handler: () => (runs += 1),
    })
    const { set } = setup([counted])
    await call(set, 'counted', { a: '1', b: '2' })
    await call(set, 'counted', { b: '2', a: '1' })
    await expect(call(set, 'counted', { a: '1', b: '2' })).rejects.toThrow(
      REPEAT_TEXT,
    )
    expect(runs).toBe(2)
  })

  test('three identical calls in one step run exactly two and the third gets the repeat text', async () => {
    let runs = 0
    const slow = defineTool({
      name: 'slow',
      description: 'Takes a moment.',
      input: z.object({ q: z.string() }),
      output: z.unknown(),
      handler: async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
        runs += 1
        return runs
      },
    })
    const { set } = setup([slow])
    const results = await Promise.allSettled([
      call(set, 'slow', { q: 'a' }),
      call(set, 'slow', { q: 'a' }),
      call(set, 'slow', { q: 'a' }),
    ])
    expect(results.map(result => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
    ])
    expect(runs).toBe(2)
  })

  test('failures are counted per turn', async () => {
    const first = setup(testChatRegistry.list())
    const second = setup(testChatRegistry.list())
    await call(first.set, 'fails', {}).catch(() => undefined)
    expect(first.state.failures).toHaveLength(1)
    expect(second.state.failures).toHaveLength(0)
  })
})

describe('chatToolSet: signal and timeouts', () => {
  function sleeper(name: string, ms: number, extra: object = {}) {
    return defineTool({
      name,
      description: 'Ignores its signal.',
      input: z.object({}),
      output: z.unknown(),
      handler: async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
        return { late: true }
      },
      ...extra,
    })
  }

  test('a tool that ignores its signal is cut at its class timeout', async () => {
    const { set } = setup([sleeper('sleepy', 400)], {
      toolTimeoutMs: { short: 50, long: 200 },
    })
    const started = Date.now()
    await expect(call(set, 'sleepy', {})).rejects.toThrow(
      /sleepy did not answer within 0\.05 s/,
    )
    expect(Date.now() - started).toBeLessThan(300)
  })

  test('a tool class picks its timeout', async () => {
    const { set } = setup(
      [sleeper('quick', 120), sleeper('patient', 120, { timeout: 'long' })],
      { toolTimeoutMs: { short: 40, long: 400 } },
    )
    await expect(call(set, 'quick', {})).rejects.toThrow(/did not answer/)
    expect(await call(set, 'patient', {})).toEqual({ late: true })
  })

  test('a tool is not started when the turn is already stopped', async () => {
    let runs = 0
    const counted = defineTool({
      name: 'counted',
      description: 'Counts runs.',
      input: z.object({}),
      output: z.unknown(),
      handler: () => (runs += 1),
    })
    const stop = new AbortController()
    stop.abort()
    const { set } = setup([counted], {}, stop.signal)
    await expect(call(set, 'counted', {})).rejects.toBeDefined()
    expect(runs).toBe(0)
  })

  test('a stop during a tool rejects with the abort, not a tool failure', async () => {
    const stop = new AbortController()
    const { set, state } = setup([sleeper('sleepy', 400)], {}, stop.signal)
    const pending = call(set, 'sleepy', {}).catch((error: unknown) => error)
    setTimeout(() => {
      stop.abort()
    }, 20)
    const error = await pending
    expect(error).not.toBeInstanceOf(ChatToolError)
    expect((error as Error).name).toBe('AbortError')
    expect(state.failures).toEqual([])
  })

  test('a timed-out tool counts as a failure and says how long', async () => {
    const { set, state } = setup([sleeper('sleepy', 400)], {
      toolTimeoutMs: { short: 30, long: 30 },
    })
    await call(set, 'sleepy', {}).catch(() => undefined)
    expect(state.failures).toEqual([
      { tool: 'sleepy', message: 'sleepy did not answer within 0.03 s' },
    ])
  })
})

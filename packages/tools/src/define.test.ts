import type { Db } from '@poe2/db'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { defineTool, requireDb, requireUser, ToolError } from './define.ts'
import { createRegistry } from './registry.ts'
import { testToolContext } from './test-context.ts'

describe('testToolContext', () => {
  test('carries a conversation id and settings when given', () => {
    const ctx = testToolContext({
      conversationId: 'c-1',
      settings: { memoryMaxEntries: 3 },
    })
    expect(ctx.conversationId).toBe('c-1')
    expect(ctx.settings).toEqual({ memoryMaxEntries: 3 })
  })
})

describe('requireDb', () => {
  test('requireDb returns the database', () => {
    const db = Symbol('db') as unknown as Db
    expect(requireDb(testToolContext({ db }))).toBe(db)
  })

  test('requireDb throws a ToolError without one', () => {
    const failure = (() => {
      try {
        return requireDb(testToolContext())
      } catch (error) {
        return error
      }
    })()
    expect(failure).toBeInstanceOf(ToolError)
    expect((failure as Error).message).toBe(
      'This tool needs the database, and this server has none (DATABASE_URL is not set)',
    )
  })
})

describe('requireUser', () => {
  test('requireUser returns the user', () => {
    const user = { id: 'u-1', role: 'member' } as const
    expect(requireUser(testToolContext({ user }))).toBe(user)
  })

  test('requireUser throws a ToolError with a safe message without a user', () => {
    const failure = (() => {
      try {
        return requireUser(testToolContext())
      } catch (error) {
        return error
      }
    })()
    expect(failure).toBeInstanceOf(ToolError)
    expect((failure as Error).message).toBe(
      'This tool needs a signed-in user, and this caller has none',
    )
  })

  test('testToolContext carries the user and the signal, and neither by default', () => {
    const user = { id: 'u-1', role: 'admin' } as const
    const signal = new AbortController().signal
    const ctx = testToolContext({ user, signal })
    expect(ctx.user).toBe(user)
    expect(ctx.signal).toBe(signal)
    expect(Object.keys(testToolContext())).not.toContain('user')
  })
})

describe('testToolContext', () => {
  test('without sources, fetch rejects and says so', async () => {
    const { sources } = testToolContext()
    await expect((sources.fetch as () => Promise<unknown>)()).rejects.toThrow(
      'this test context has no sources',
    )
  })

  test('overrides replace the defaults', () => {
    expect(testToolContext({ requestId: 'r-9' }).requestId).toBe('r-9')
    expect(testToolContext().db).toBeUndefined()
  })
})

describe('defineTool output', () => {
  test('a tool defined without an output, or returning another shape, fails typecheck', () => {
    const base = { name: 't', description: 't', input: z.object({}) }
    // @ts-expect-error output is required
    defineTool({ ...base, handler: () => null })
    defineTool({
      ...base,
      output: z.object({ n: z.number() }),
      // @ts-expect-error the handler must return what output declares
      handler: () => ({ n: 'one' }),
    })
    expect(
      defineTool({ ...base, output: z.null(), handler: () => null }).name,
    ).toBe('t')
  })
})

describe('tool metadata', () => {
  const base = {
    name: 't',
    description: 't',
    input: z.object({}),
    output: z.null(),
    handler: () => null,
  }

  test('a tool without metadata is offered in the chat and over MCP, needs the member role and is short', () => {
    const tool = defineTool(base)
    expect(tool.offeredIn).toEqual(['chat', 'mcp'])
    expect(tool.role).toBe('member')
    expect(tool.timeout).toBe('short')
  })

  test('declared metadata is kept', () => {
    const tool = defineTool({
      ...base,
      offeredIn: ['mcp'],
      role: 'admin',
      timeout: 'long',
    })
    expect(tool).toMatchObject({
      offeredIn: ['mcp'],
      role: 'admin',
      timeout: 'long',
    })
  })

  test('a registered tool exposes its timeout class', () => {
    const registered = createRegistry([
      defineTool({ ...base, timeout: 'long' }),
    ]).get('t')
    expect(registered?.timeout).toBe('long')
  })

  test('createRegistry rejects a tool offered nowhere', () => {
    expect(() =>
      createRegistry([defineTool({ ...base, offeredIn: [] })]),
    ).toThrow('tool is offered nowhere: t')
  })
})

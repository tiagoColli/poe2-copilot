import { describe, expect, test, vi } from 'vitest'
import { loadSkillOutput, withOrigins } from '@poe2/shapes'
import { z } from 'zod'
import { defineTool, ToolError, toolJsonSchema } from './define.ts'
import { registry } from './index.ts'
import { ping } from './ping.ts'
import { testToolContext } from './test-context.ts'
import { createRegistry } from './registry.ts'
import { ORIGIN_EXEMPT, originGaps } from './test-origins.ts'

const ctx = testToolContext({ requestId: 'req-1' })

function named(name: string) {
  return defineTool({
    output: z.unknown(),
    name,
    description: `tool ${name}`,
    input: z.object({}),
    handler: () => name,
  })
}

describe('createRegistry', () => {
  test('a registered tool exposes its name, description and input JSON Schema', () => {
    const [tool] = registry.list()
    expect(tool?.name).toBe('ping')
    expect(tool?.description).toMatch(/\S/)
    expect(tool && toolJsonSchema(tool)).toMatchObject({
      type: 'object',
      properties: { message: { type: 'string' } },
    })
    expect(registry.get('ping')).toMatchObject({
      name: ping.name,
      description: ping.description,
      input: ping.input,
    })
  })

  test('computes each JSON Schema once, at construction', () => {
    const [tool] = registry.list()
    expect(tool?.jsonSchema).toEqual(toolJsonSchema(ping))
    expect(registry.get('ping')?.jsonSchema).toBe(tool?.jsonSchema)
  })

  test('rejects a tool whose input cannot become JSON Schema', () => {
    const dated = defineTool({
      output: z.unknown(),
      name: 'dated',
      description: 'dated',
      input: z.object({ at: z.date() }),
      handler: () => null,
    })
    expect(() => createRegistry([dated])).toThrow(
      'invalid input schema for tool: dated',
    )
  })

  test('rejects a duplicate tool name at construction', () => {
    expect(() => createRegistry([named('ping'), named('ping')])).toThrow(
      'duplicate tool name: ping',
    )
  })

  test('rejects a tool name outside the MCP charset', () => {
    expect(() => createRegistry([named('bad name/x')])).toThrow(
      'invalid tool name: bad name/x',
    )
  })

  test.each([[''], ['a'.repeat(129)]])('rejects the tool name %j', name => {
    expect(() => createRegistry([named(name)])).toThrow('invalid tool name')
  })

  test.each([['a.b-c_1'], ['a'.repeat(128)]])('accepts the name %j', name => {
    expect(createRegistry([named(name)]).get(name)?.name).toBe(name)
  })

  test('lists tools in registration order', () => {
    const r = createRegistry([named('c'), named('a'), named('b')])
    expect(r.list().map(t => t.name)).toEqual(['c', 'a', 'b'])
  })

  test('an empty registry lists nothing', () => {
    expect(createRegistry([]).list()).toEqual([])
  })
})

describe('registry.call', () => {
  test('returns unknown_tool without running anything', async () => {
    const handler = vi.fn()
    const r = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 't',
        description: 't',
        input: z.object({}),
        handler,
      }),
    ])
    expect(await r.call('nope', {}, ctx)).toEqual({ kind: 'unknown_tool' })
    expect(handler).not.toHaveBeenCalled()
  })

  test('returns invalid_input with path and message only', async () => {
    const handler = vi.fn()
    const r = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 'echo',
        description: 'echo',
        input: z.object({ message: z.string() }),
        handler,
      }),
    ])
    const result = await r.call('echo', { message: 5 }, ctx)
    expect(result.kind).toBe('invalid_input')
    if (result.kind !== 'invalid_input') return
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toEqual({
      path: ['message'],
      message: expect.any(String) as string,
    })
    expect(JSON.stringify(result)).not.toContain('5')
    expect(handler).not.toHaveBeenCalled()
  })

  test('strips keys the schema does not know', async () => {
    const handler = vi.fn(() => 'ok')
    const r = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 'echo',
        description: 'echo',
        input: z.object({ message: z.string() }),
        handler,
      }),
    ])
    await r.call('echo', { message: 'hi', zzz: 1 }, ctx)
    expect(handler).toHaveBeenCalledWith({ message: 'hi' }, ctx)
  })

  test.each([[undefined], [null], [[]], ['str']])(
    'returns invalid_input at the root for %j',
    async input => {
      const result = await registry.call('ping', input, ctx)
      expect(result).toMatchObject({
        kind: 'invalid_input',
        issues: [{ path: [] }],
      })
    },
  )

  test('rethrows a ToolError as is', async () => {
    const error = new ToolError('unknown item')
    const r = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 'fails',
        description: 'fails',
        input: z.object({}),
        handler: () => {
          throw error
        },
      }),
    ])
    await expect(r.call('fails', {}, ctx)).rejects.toBe(error)
  })

  test.each([[new Error('boom')], ['x']])(
    'rethrows a handler throw as is (%s)',
    async thrown => {
      const r = createRegistry([
        defineTool({
          output: z.unknown(),
          name: 'fails',
          description: 'fails',
          input: z.object({}),
          handler: () => Promise.reject(thrown as Error),
        }),
      ])
      await expect(r.call('fails', {}, ctx)).rejects.toBe(thrown)
    },
  )

  test('passes the context to the handler', async () => {
    const handler = vi.fn()
    const r = createRegistry([
      defineTool({
        output: z.unknown(),
        name: 't',
        description: 't',
        input: z.object({}),
        handler,
      }),
    ])
    await r.call('t', {}, ctx)
    expect(handler).toHaveBeenCalledWith({}, ctx)
  })
})

describe('ToolError', () => {
  test('is an Error named ToolError', () => {
    const error = new ToolError('safe')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('ToolError')
    expect(error.message).toBe('safe')
  })
})

describe('origins', () => {
  const tool = (name: string, output: z.ZodType) =>
    defineTool({
      name,
      description: name,
      input: z.object({}),
      output,
      handler: () => null,
    })
  const origins = z.array(z.object({ source: z.string() }))

  test('originGaps flags a tool whose origins is not an origin list', () => {
    expect(
      originGaps([tool('bad', z.object({ origins: z.array(z.string()) }))], {}),
    ).toEqual(['bad: origins is not a list of origins'])
    expect(originGaps([tool('loose', z.object({ origins }))], {})).toHaveLength(
      1,
    )
  })

  test('originGaps accepts a tool with a real origins list and an exempt tool without one', () => {
    expect(
      originGaps(
        [tool('ok', z.object(withOrigins({}))), tool('free', z.object({}))],
        {
          free: { reason: 'reads no source' },
        },
      ),
    ).toEqual([])
  })

  test('originGaps flags a missing origins key and a non-object output', () => {
    expect(
      originGaps([tool('a', z.object({})), tool('b', z.unknown())], {}),
    ).toEqual(['a: output has no origins', 'b: output is not an object schema'])
  })

  test('originGaps flags an exemption without a reason, one that is not registered and one that declares origins', () => {
    expect(
      originGaps([tool('t', z.object(withOrigins({})))], {
        t: { reason: ' ' },
        ghost: { reason: 'x' },
      }),
    ).toEqual([
      't: exemption has no reason',
      't: exempt but declares origins',
      'ghost: exempt but not registered',
    ])
  })

  test('a pending exemption may name a tool that is not registered yet', () => {
    expect(
      originGaps([], { later: { reason: 'x', pending: 'skills' } }),
    ).toEqual([])
    const pending = Object.entries(ORIGIN_EXEMPT).filter(
      ([, e]) => e.pending !== undefined,
    )
    expect(pending).toEqual([])
  })

  test('every tool outside the exception list has an origins list in its output schema', () => {
    expect(originGaps(registry.list(), ORIGIN_EXEMPT)).toEqual([])
  })
})

describe('surfaces', () => {
  const MCP_ONLY = [
    'list_jobs',
    'run_job',
    'job_run_status',
    'import_guide_links',
  ]
  /** Tools the chat offers and MCP does not, each with why. */
  const CHAT_ONLY: Record<string, string> = {
    memory_save:
      "writes the signed-in user's memory; there is no user over MCP or /tools",
    load_skill:
      'reads the skill files of this repository; no meaning in a local MCP client',
  }
  const names = (tools: readonly { name: string }[]) =>
    tools.map(tool => tool.name)
  const all = names(registry.list())

  test('the chat offers every tool except the MCP-only ones', () => {
    expect(names(registry.offeredIn('chat'))).toEqual(
      all.filter(name => !MCP_ONLY.includes(name)),
    )
  })

  test('the chat offers no job tool and not import_guide_links', () => {
    const offered = names(registry.offeredIn('chat'))
    for (const name of MCP_ONLY) expect(offered).not.toContain(name)
  })

  test('MCP offers every tool except the chat-only ones', () => {
    expect(names(registry.offeredIn('mcp'))).toEqual(
      all.filter(name => !(name in CHAT_ONLY)),
    )
  })

  test('the MCP-only tools need the admin role', () => {
    for (const name of MCP_ONLY) {
      expect(registry.get(name)?.role).toBe('admin')
    }
  })

  test('every tool is offered somewhere', () => {
    for (const tool of registry.list()) {
      expect(tool.offeredIn.length).toBeGreaterThan(0)
    }
  })

  test('the exception lists name tools that exist', () => {
    for (const name of [...MCP_ONLY, ...Object.keys(CHAT_ONLY)]) {
      expect(registry.get(name), name).toBeDefined()
    }
  })

  test('a chat-only tool is listed for the chat and not for MCP', () => {
    const only = defineTool({
      ...{ name: 'only', description: 'only', input: z.object({}) },
      output: z.null(),
      offeredIn: ['chat'],
      handler: () => null,
    })
    const r = createRegistry([named('a'), only])
    expect(names(r.offeredIn('chat'))).toEqual(['a', 'only'])
    expect(names(r.offeredIn('mcp'))).toEqual(['a'])
  })

  test('load_skill is offered in the chat and not in MCP', () => {
    expect(names(registry.offeredIn('chat'))).toContain('load_skill')
    expect(names(registry.offeredIn('mcp'))).not.toContain('load_skill')
    expect(registry.get('load_skill')?.role).toBe('member')
  })

  test("load_skill's output schema is the one exported by @poe2/shapes", () => {
    expect(registry.get('load_skill')?.output).toBe(loadSkillOutput)
  })

  test('economy_leagues is long and the database tools are short', () => {
    expect(registry.get('economy_leagues')?.timeout).toBe('long')
    expect(registry.get('kb_search')?.timeout).toBe('short')
    expect(registry.get('league_state')?.timeout).toBe('short')
  })
})

describe('input fields that name a user', () => {
  const BANNED = ['user', 'userid', 'owner', 'ownerid', 'accountid']
  const normal = (key: string) => key.toLowerCase().replaceAll(/[_-]/g, '')

  /** Every property name, at any depth, that names a user or an owner. */
  function bannedFields(node: unknown, path: string[] = []): string[] {
    if (typeof node !== 'object' || node === null) return []
    const found: string[] = []
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' && typeof value === 'object' && value !== null) {
        for (const name of Object.keys(value as object)) {
          if (BANNED.includes(normal(name)))
            found.push([...path, name].join('.'))
        }
      }
      found.push(...bannedFields(value, [...path, key]))
    }
    return found
  }

  const inputOf = (input: z.ZodObject) => z.toJSONSchema(input, { io: 'input' })

  test('no tool input has a field that names a user or an owner', () => {
    for (const tool of registry.list()) {
      expect(bannedFields(tool.jsonSchema), tool.name).toEqual([])
    }
  })

  test('the field-name check finds a banned name in a record, a tuple and a nullable object', () => {
    const owner = z.object({ owner: z.string() })
    expect(
      bannedFields(inputOf(z.object({ userId: z.string() }))),
    ).toHaveLength(1)
    expect(
      bannedFields(inputOf(z.object({ items: z.array(owner) }))),
    ).toHaveLength(1)
    expect(
      bannedFields(
        inputOf(
          z.object({
            m: z.record(z.string(), z.object({ userId: z.string() })),
          }),
        ),
      ),
    ).toHaveLength(1)
    expect(
      bannedFields(inputOf(z.object({ t: z.tuple([owner]) }))),
    ).toHaveLength(1)
    expect(
      bannedFields(inputOf(z.object({ n: owner.nullable() }))),
    ).toHaveLength(1)
  })

  test.each([
    ['UserID'],
    ['user-id'],
    ['OwnerId'],
    ['user_id'],
    ['account_id'],
  ])('the check normalises %s', name => {
    expect(
      bannedFields(inputOf(z.object({ [name]: z.string() }))),
    ).toHaveLength(1)
  })

  test('username and users are fine', () => {
    expect(
      bannedFields(
        inputOf(z.object({ username: z.string(), users: z.number() })),
      ),
    ).toEqual([])
  })

  test('a field named properties does not hide its children', () => {
    const schema = inputOf(
      z.object({ properties: z.object({ userId: z.string() }) }),
    )
    expect(bannedFields(schema)).toEqual(['properties.properties.userId'])
  })
})

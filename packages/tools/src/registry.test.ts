import { createLogger } from '@poe2/core'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import {
  defineTool,
  ToolError,
  toolJsonSchema,
  type ToolContext,
} from './define.ts'
import { registry } from './index.ts'
import { ping } from './ping.ts'
import { createRegistry } from './registry.ts'

const ctx: ToolContext = {
  logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
  requestId: 'req-1',
}

function named(name: string) {
  return defineTool({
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
      defineTool({ name: 't', description: 't', input: z.object({}), handler }),
    ])
    expect(await r.call('nope', {}, ctx)).toEqual({ kind: 'unknown_tool' })
    expect(handler).not.toHaveBeenCalled()
  })

  test('returns invalid_input with path and message only', async () => {
    const handler = vi.fn()
    const r = createRegistry([
      defineTool({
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
      defineTool({ name: 't', description: 't', input: z.object({}), handler }),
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

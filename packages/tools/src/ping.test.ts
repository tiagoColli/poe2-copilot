import { createLogger } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import { toolJsonSchema, type ToolContext } from './define.ts'
import { registry } from './index.ts'
import { ping } from './ping.ts'

const ctx: ToolContext = {
  logger: createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} }),
  requestId: 'req-1',
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

describe('ping', () => {
  test('answers pong without a message key when none is given', async () => {
    const result = await registry.call('ping', {}, ctx)
    expect(result).toEqual({
      kind: 'ok',
      value: { pong: true, at: expect.stringMatching(ISO) as string },
    })
    if (result.kind === 'ok') expect(result.value).not.toHaveProperty('message')
  })

  test('echoes the message', async () => {
    expect(await registry.call('ping', { message: 'hi' }, ctx)).toEqual({
      kind: 'ok',
      value: {
        pong: true,
        message: 'hi',
        at: expect.stringMatching(ISO) as string,
      },
    })
  })

  test('rejects a message over 1000 characters', async () => {
    const result = await registry.call(
      'ping',
      { message: 'x'.repeat(1001) },
      ctx,
    )
    expect(result.kind).toBe('invalid_input')
  })

  test('advertises the input schema without additionalProperties', () => {
    const schema = toolJsonSchema(ping)
    expect(schema).toMatchObject({
      type: 'object',
      properties: { message: { type: 'string', maxLength: 1000 } },
    })
    expect(schema).not.toHaveProperty('additionalProperties')
    expect(schema).not.toHaveProperty('required')
  })
})

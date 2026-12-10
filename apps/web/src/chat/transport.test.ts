import { chatSendBody } from '@poe2/shapes'
import type { UIMessage } from 'ai'
import { describe, expect, test } from 'vitest'
import { chatRequestBody } from './transport'

const schema = chatSendBody(50_000)
const user = (id: string, text: string): UIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
})

describe('chatRequestBody', () => {
  test('sends the body the chat route accepts for a message the client just added', () => {
    const body = chatRequestBody('c1', [user('m1', 'hi')], new Set(['m1']))
    expect(body).toEqual({
      conversationId: 'c1',
      message: { clientId: 'm1', text: 'hi' },
    })
    expect(schema.safeParse(body).success).toBe(true)
  })

  test('a regenerate or edit send has no message', () => {
    const body = chatRequestBody('c1', [user('m1', 'hi')], new Set())
    expect(body).toEqual({ conversationId: 'c1' })
    expect(schema.safeParse(body).success).toBe(true)
  })

  test('an assistant message last sends no message', () => {
    const body = chatRequestBody(
      'c1',
      [user('m1', 'hi'), { id: 'a1', role: 'assistant', parts: [] }],
      new Set(['m1']),
    )
    expect(body).toEqual({ conversationId: 'c1' })
  })
})

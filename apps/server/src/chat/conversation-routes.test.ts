import { createLogger } from '@poe2/core'
import { conversationItemSchema, conversationReadSchema } from '@poe2/shapes'
import { afterEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { ApiUser } from './api.ts'
import { conversationRoutes } from './conversation-routes.ts'
import {
  createConversationService,
  MAX_MESSAGE_CHARS,
  type ConversationData,
} from './conversation-service.ts'
import { createFakeStore } from './test-data.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const A: ApiUser = { id: 'user-a', role: 'member' }
const B: ApiUser = { id: 'user-b', role: 'member' }
const MISSING = '019e0000-0000-7000-8000-000000000000'

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

function build() {
  const store = createFakeStore()
  const routes = conversationRoutes<ConversationData>({
    serviceFor: data => createConversationService({ data, logger }),
  })
  return { store, routes }
}

async function server() {
  const { store, routes } = build()
  chat = await startTestChat({
    routes,
    context: user => store.forUser(user.id),
  })
  const url = chat.url
  async function call(
    user: ApiUser | undefined,
    method: string,
    path: string,
    body?: unknown,
  ) {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: {
        ...(user && asUser(user)),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    }
  }
  return { store, call }
}

async function conversationWithAnswer(
  call: Awaited<ReturnType<typeof server>>['call'],
  store: ReturnType<typeof createFakeStore>,
) {
  const made = conversationItemSchema.parse(
    (await call(A, 'POST', '/api/conversations', {})).body,
  )
  const data = store.forUser(A.id)
  const user = await data.messages.append({
    conversationId: made.id,
    role: 'user',
    parts: [{ type: 'text', text: 'hello' }],
    clientId: 'c1',
  })
  const answer = await data.messages.append({
    conversationId: made.id,
    parentId: user?.message.id ?? '',
    role: 'assistant',
    parts: [{ type: 'text', text: 'hi' }],
  })
  return {
    id: made.id,
    userMessage: user?.message.id ?? '',
    answer: answer?.message.id ?? '',
  }
}

describe('the five plain routes', () => {
  test('creates, lists, reads, renames and deletes a conversation', async () => {
    const { call } = await server()
    const created = await call(A, 'POST', '/api/conversations', {
      title: '  Boss tips  ',
    })
    expect(created.status).toBe(201)
    const item = conversationItemSchema.parse(created.body)
    expect(item.title).toBe('Boss tips')

    const listed = await call(A, 'GET', '/api/conversations')
    expect(listed.status).toBe(200)
    expect(z.array(conversationItemSchema).parse(listed.body)).toHaveLength(1)

    const read = await call(A, 'GET', `/api/conversations/${item.id}`)
    expect(read.status).toBe(200)
    expect(conversationReadSchema.parse(read.body).conversation.id).toBe(
      item.id,
    )

    const renamed = await call(A, 'PATCH', `/api/conversations/${item.id}`, {
      title: 'New name',
    })
    expect(renamed.status).toBe(200)
    expect(conversationItemSchema.parse(renamed.body).title).toBe('New name')

    const removed = await call(A, 'DELETE', `/api/conversations/${item.id}`)
    expect(removed.status).toBe(204)
    expect((await call(A, 'GET', `/api/conversations/${item.id}`)).status).toBe(
      404,
    )
  })

  test('the read answer carries a status on every message', async () => {
    const { call, store } = await server()
    const { id } = await conversationWithAnswer(call, store)
    const read = conversationReadSchema.parse(
      (await call(A, 'GET', `/api/conversations/${id}`)).body,
    )
    expect(read.path.map(m => m.status)).toEqual(['complete', 'complete'])
  })

  test('rejects bad titles and extra fields', async () => {
    const { call } = await server()
    const { id } = conversationItemSchema.parse(
      (await call(A, 'POST', '/api/conversations', {})).body,
    )
    const rename = (body: unknown) =>
      call(A, 'PATCH', `/api/conversations/${id}`, body)
    expect((await rename({ title: '' })).status).toBe(400)
    expect((await rename({ title: '   ' })).status).toBe(400)
    expect((await rename({ title: 'x'.repeat(120) })).status).toBe(200)
    expect((await rename({ title: 'x'.repeat(121) })).status).toBe(400)
    const stray = await rename({ title: 'ok', userId: 'user-b' })
    expect(stray.status).toBe(400)
    expect(stray.body).toMatchObject({ error: 'invalid_request' })
  })

  test('answers 404 for a malformed id, 405 with Allow for another method, 401 without a session', async () => {
    const { call } = await server()
    expect((await call(A, 'GET', '/api/conversations/abc')).status).toBe(404)
    expect((await call(A, 'GET', '/api/conversations/x%20y')).status).toBe(404)
    expect((await call(A, 'GET', '/api/conversations/%2e%2e')).status).toBe(404)
    const put = await call(A, 'PUT', `/api/conversations/${MISSING}`)
    expect(put.status).toBe(405)
    expect(put.headers.get('allow')).toBe('GET, PATCH, DELETE')
    expect((await call(undefined, 'GET', '/api/conversations')).status).toBe(
      401,
    )
    expect(
      (await call(A, 'GET', `/api/conversations/${MISSING}/`)).status,
    ).toBe(404)
  })

  test('rejects a body that is not JSON, of the wrong type or too large', async () => {
    const { call } = await server()
    const url = `${chat?.url ?? ''}/api/conversations`
    const post = (headers: Record<string, string>, body: string) =>
      fetch(url, {
        method: 'POST',
        headers: { ...asUser(A), ...headers },
        body,
      })
    expect(
      (await post({ 'content-type': 'application/json' }, '{nope')).status,
    ).toBe(400)
    expect((await post({ 'content-type': 'text/plain' }, '{}')).status).toBe(
      415,
    )
    expect(
      (
        await post(
          { 'content-type': 'application/json' },
          JSON.stringify({ title: 'x'.repeat(1_100_000) }),
        )
      ).status,
    ).toBe(413)
    expect((await call(A, 'GET', '/api/conversations')).status).toBe(200)
  })
})

describe('edit and regenerate', () => {
  test('edit returns the new current path with the sibling, once per client id', async () => {
    const { call, store } = await server()
    const { id, userMessage } = await conversationWithAnswer(call, store)
    const path = `/api/conversations/${id}/messages/${userMessage}/edit`
    const first = await call(A, 'POST', path, {
      clientId: 'e1',
      text: 'changed',
    })
    expect(first.status).toBe(200)
    const read = conversationReadSchema.parse(first.body)
    expect(read.path).toHaveLength(1)
    expect(read.path[0]?.parts).toEqual([{ type: 'text', text: 'changed' }])
    await call(A, 'POST', path, { clientId: 'e1', text: 'changed' })
    expect(store.allMessages().filter(m => m.role === 'user')).toHaveLength(2)
  })

  test('edit text of 50,000 is accepted; 50,001, whitespace, a missing client id or a stray field are 400', async () => {
    const { call, store } = await server()
    const { id, userMessage } = await conversationWithAnswer(call, store)
    const path = `/api/conversations/${id}/messages/${userMessage}/edit`
    const edit = (body: unknown) => call(A, 'POST', path, body)
    expect(
      (await edit({ clientId: 'a', text: 'x'.repeat(MAX_MESSAGE_CHARS) }))
        .status,
    ).toBe(200)
    for (const body of [
      { clientId: 'b', text: 'x'.repeat(MAX_MESSAGE_CHARS + 1) },
      { clientId: 'b', text: '   ' },
      { text: 'x' },
      { clientId: 'b', text: 'x', userId: 'user-b' },
    ]) {
      expect((await edit(body)).status).toBe(400)
    }
  })

  test('regenerate returns the new current path ending in an empty interrupted shell', async () => {
    const { call, store } = await server()
    const { id, answer } = await conversationWithAnswer(call, store)
    const response = await call(
      A,
      'POST',
      `/api/conversations/${id}/messages/${answer}/regenerate`,
    )
    expect(response.status).toBe(200)
    const read = conversationReadSchema.parse(response.body)
    expect(read.path.at(-1)).toMatchObject({
      role: 'assistant',
      status: 'interrupted',
      parts: [],
    })
    expect(read.path.at(-1)?.id).not.toBe(answer)
  })

  test('a wrong role is 400', async () => {
    const { call, store } = await server()
    const { id, answer } = await conversationWithAnswer(call, store)
    const response = await call(
      A,
      'POST',
      `/api/conversations/${id}/messages/${answer}/edit`,
      { clientId: 'e', text: 'x' },
    )
    expect(response.status).toBe(400)
    expect(response.body).toEqual({ error: 'wrong_message_role' })
  })
})

describe('an archived conversation', () => {
  test('GET returns archived, its summary and an empty path; PATCH is 409', async () => {
    const { call, store } = await server()
    const { id } = await conversationWithAnswer(call, store)
    store.archive(id, 'Boss tips were discussed.')
    const read = conversationReadSchema.parse(
      (await call(A, 'GET', `/api/conversations/${id}`)).body,
    )
    expect(read).toMatchObject({
      archived: true,
      summary: 'Boss tips were discussed.',
      path: [],
    })
    const patch = await call(A, 'PATCH', `/api/conversations/${id}`, {
      title: 'x',
    })
    expect([patch.status, patch.body]).toEqual([409, { error: 'archived' }])
    expect((await call(A, 'DELETE', `/api/conversations/${id}`)).status).toBe(
      204,
    )
  })
})

describe('another user', () => {
  test('every route answers 404 for a conversation that is not theirs, and nothing changes', async () => {
    const { call, store } = await server()
    const { id, userMessage, answer } = await conversationWithAnswer(
      call,
      store,
    )
    const { routes } = build()
    const samples: Record<string, [string, string, unknown?]> = {
      'POST /api/conversations': ['', ''],
      'GET /api/conversations': ['', ''],
      'GET /api/conversations/:id': ['GET', `/api/conversations/${id}`],
      'PATCH /api/conversations/:id': [
        'PATCH',
        `/api/conversations/${id}`,
        { title: 'stolen' },
      ],
      'DELETE /api/conversations/:id': ['DELETE', `/api/conversations/${id}`],
      'POST /api/conversations/:id/messages/:messageId/edit': [
        'POST',
        `/api/conversations/${id}/messages/${userMessage}/edit`,
        { clientId: 'e', text: 'x' },
      ],
      'POST /api/conversations/:id/messages/:messageId/regenerate': [
        'POST',
        `/api/conversations/${id}/messages/${answer}/regenerate`,
      ],
    }
    expect(Object.keys(samples).sort()).toEqual(
      routes.map(route => `${route.method} ${route.pattern}`).sort(),
    )
    const before = JSON.stringify(store.allMessages())
    for (const [key, [method, path, body]] of Object.entries(samples)) {
      if (method === '') continue
      const response = await call(B, method, path, body)
      expect(response.status, key).toBe(404)
    }
    expect(JSON.stringify(store.allMessages())).toBe(before)
    const list = await call(B, 'GET', '/api/conversations')
    expect(list.body).toEqual([])
    const owner = conversationReadSchema.parse(
      (await call(A, 'GET', `/api/conversations/${id}`)).body,
    )
    expect(owner.conversation.title).toBeNull()
  })

  test('also answers 404 when the conversation is archived', async () => {
    const { call, store } = await server()
    const { id } = await conversationWithAnswer(call, store)
    store.archive(id, 's')
    expect((await call(B, 'GET', `/api/conversations/${id}`)).status).toBe(404)
    expect(
      (await call(B, 'PATCH', `/api/conversations/${id}`, { title: 'x' }))
        .status,
    ).toBe(404)
  })
})

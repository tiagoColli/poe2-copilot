import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { createMockApi } from '../test-msw'
import {
  ApiFailure,
  createConversation,
  deleteConversation,
  listConversations,
  readConversation,
  renameConversation,
  SignedOut,
  stopTurn,
} from './conversations'

const server = createMockApi()

const ID = '0190a1b2-0000-7000-8000-000000000001'
const MSG = '0190a1b2-0000-7000-8000-000000000002'
const item = {
  id: ID,
  title: 'Boots',
  createdAt: '2026-12-09T10:00:00.000Z',
  updatedAt: '2026-12-09T11:00:00.000Z',
}

function read(overrides: Record<string, unknown> = {}) {
  return {
    conversation: item,
    path: [
      {
        id: MSG,
        role: 'assistant',
        status: 'streaming',
        parts: [{ type: 'text', text: 'hi' }],
        createdAt: '2026-12-09T11:00:00.000Z',
      },
    ],
    problems: [],
    archived: false,
    summary: null,
    ...overrides,
  }
}

describe('conversations client', () => {
  test('lists conversations', async () => {
    server.use(http.get('/api/conversations', () => HttpResponse.json([item])))
    expect(await listConversations()).toEqual([item])
  })

  test('reads a conversation with message status, archived and summary', async () => {
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(read({ archived: true, summary: 'We chose boots.' })),
      ),
    )
    const view = await readConversation(ID)
    expect(view.messages).toHaveLength(1)
    expect(view.statuses[MSG]).toBe('streaming')
    expect(view.archived).toBe(true)
    expect(view.summary).toBe('We chose boots.')
  })

  test('creates a conversation', async () => {
    server.use(
      http.post('/api/conversations', () =>
        HttpResponse.json(item, { status: 201 }),
      ),
    )
    expect((await createConversation()).id).toBe(ID)
  })

  test('renames a conversation', async () => {
    let body: unknown
    server.use(
      http.patch(`/api/conversations/${ID}`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ ...item, title: 'New' })
      }),
    )
    expect((await renameConversation(ID, 'New')).title).toBe('New')
    expect(body).toEqual({ title: 'New' })
  })

  test('deletes a conversation, and a 404 means it is already gone', async () => {
    server.use(
      http.delete(`/api/conversations/${ID}`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
    )
    await expect(deleteConversation(ID)).resolves.toBeUndefined()
  })

  test('a malformed body is rejected', async () => {
    server.use(
      http.get('/api/conversations', () => HttpResponse.json({ nope: 1 })),
    )
    await expect(listConversations()).rejects.toBeInstanceOf(ApiFailure)
  })

  test('a body whose parts fail validation is rejected', async () => {
    server.use(
      http.get(`/api/conversations/${ID}`, () =>
        HttpResponse.json(
          read({
            path: [
              {
                id: MSG,
                role: 'assistant',
                status: 'complete',
                parts: [{ type: 'text' }],
                createdAt: '2026-12-09T11:00:00.000Z',
              },
            ],
          }),
        ),
      ),
    )
    await expect(readConversation(ID)).rejects.toMatchObject({
      code: 'bad_response',
    })
  })

  test('a 401 raises SignedOut', async () => {
    server.use(
      http.get('/api/conversations', () =>
        HttpResponse.json({ error: 'unauthorized' }, { status: 401 }),
      ),
    )
    await expect(listConversations()).rejects.toBeInstanceOf(SignedOut)
  })

  test('stop sends the message id when it has one', async () => {
    let body: unknown
    server.use(
      http.post(`/api/chat/${ID}/stop`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ stopped: true })
      }),
    )
    expect(await stopTurn(ID, MSG)).toBe(true)
    expect(body).toEqual({ messageId: MSG })
  })
})

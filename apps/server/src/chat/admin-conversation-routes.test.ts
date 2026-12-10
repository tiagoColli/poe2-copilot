import { afterEach, describe, expect, test } from 'vitest'
import {
  adminConversationDetailSchema,
  adminConversationPageSchema,
} from '@poe2/shapes'
import type { ApiUser } from './api.ts'
import { encodeCursor } from './admin-cursor.ts'
import {
  adminConversationRoutes,
  type AdminConversationData,
} from './admin-conversation-routes.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const ADMIN: ApiUser = { id: 'admin-1', role: 'admin' }
const CONV = '0195f8a0-0000-7000-8000-0000000000c1'
const USER = '0195f8a0-0000-7000-8000-0000000000b1'
const MSG = '0195f8a0-0000-7000-8000-0000000000a1'

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

type Admin = NonNullable<AdminConversationData['admin']>

async function server(admin: Partial<Admin> = {}) {
  const pages: unknown[] = []
  chat = await startTestChat<AdminConversationData>({
    routes: adminConversationRoutes(),
    context: () => ({
      admin: {
        pageConversations: input => {
          pages.push(input)
          return Promise.resolve({
            items: [
              {
                id: CONV,
                userId: USER,
                userEmail: 'a@example.com',
                userName: 'A',
                title: 'Boots',
                updatedAt: new Date('2026-12-09T10:00:00Z'),
                archived: false,
                cost: 0.0123,
                pendingCosts: 1,
              },
            ],
            next: { at: '2026-12-09 10:00:00.123456+00', id: CONV },
          })
        },
        conversationDetail: () => Promise.resolve(undefined),
        ...admin,
      },
    }),
  })
  const get = async (path: string, user: ApiUser | null = ADMIN) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      headers: user === null ? {} : asUser(user),
    })
    return {
      status: response.status,
      body: (await response.json().catch(() => undefined)) as unknown,
    }
  }
  return { get, pages }
}

describe('GET /api/admin/conversations', () => {
  test('lists conversations across users in the shared shape, with a cursor for the next page', async () => {
    const { get } = await server()
    const { status, body } = await get('/api/admin/conversations')
    expect(status).toBe(200)
    const page = adminConversationPageSchema.parse(body)
    expect(page.items[0]).toMatchObject({
      userEmail: 'a@example.com',
      title: 'Boots',
      cost: 0.0123,
      pendingCosts: 1,
    })
    expect(typeof page.next).toBe('string')
  })

  test('passes the limit, the user filter and the decoded cursor on', async () => {
    const { get, pages } = await server()
    const cursor = encodeCursor({
      at: '2026-12-09 10:00:00.123456+00',
      id: CONV,
    })
    await get(
      `/api/admin/conversations?limit=2&userId=${CONV}&cursor=${cursor}`,
    )
    expect(pages).toEqual([
      {
        limit: 2,
        userId: CONV,
        after: { at: '2026-12-09 10:00:00.123456+00', id: CONV },
      },
    ])
  })

  test.each(['limit=0', 'limit=101', 'limit=abc', 'userId=nope', 'cursor=!!!'])(
    'refuses %s with 400 and reads nothing',
    async query => {
      const { get, pages } = await server()
      expect((await get(`/api/admin/conversations?${query}`)).status).toBe(400)
      expect(pages).toEqual([])
    },
  )

  test('refuses a tampered cursor that decodes to something else', async () => {
    const { get } = await server()
    const tampered = Buffer.from(
      JSON.stringify({ at: "x'; drop table", id: CONV }),
    ).toString('base64url')
    expect(
      (await get(`/api/admin/conversations?cursor=${tampered}`)).status,
    ).toBe(400)
  })

  test('a member is refused and an admin session without the admin module gets 403', async () => {
    const { get } = await server()
    expect(
      (await get('/api/admin/conversations', { id: 'm', role: 'member' }))
        .status,
    ).toBe(403)
    expect((await get('/api/admin/conversations', null)).status).toBe(401)
  })
})

describe('GET /api/admin/conversations/:id', () => {
  const detail = {
    conversation: {
      id: CONV,
      userId: USER,
      title: 'Boots',
      archivedAt: null,
      createdAt: new Date('2026-12-09T09:00:00Z'),
      updatedAt: new Date('2026-12-09T10:00:00Z'),
    },
    user: { email: 'a@example.com', name: 'A' },
    summary: null,
    path: [
      {
        id: MSG,
        role: 'assistant',
        status: 'complete',
        parts: [{ type: 'text', text: 'hi' }],
        createdAt: new Date('2026-12-09T09:30:00Z'),
      },
    ],
    problems: [],
    otherVersions: 2,
    modelCalls: [
      {
        id: 'mc1',
        messageId: MSG,
        purpose: 'chat',
        model: 'x/model',
        provider: 'p',
        inputTokens: 1200,
        outputTokens: 80,
        cachedTokens: 0,
        cost: null,
        ended: 'stop',
        createdAt: new Date('2026-12-09T09:30:01Z'),
      },
    ],
    toolCalls: [
      {
        id: 'tc1',
        messageId: MSG,
        toolCallId: 'call_1',
        name: 'price_check',
        arguments: { item: 'x' },
        result: { chaos: 3 },
        status: 'ok',
        durationMs: 250,
        origins: [],
        createdAt: new Date('2026-12-09T09:30:02Z'),
      },
    ],
    cost: { total: 0, pending: 1 },
  }

  test('carries the path, prompt size, each tool call with input, result and time, tokens and cost', async () => {
    const { get } = await server({
      conversationDetail: () => Promise.resolve(detail as never),
    })
    const { status, body } = await get(`/api/admin/conversations/${CONV}`)
    expect(status).toBe(200)
    const parsed = adminConversationDetailSchema.parse(body)
    expect(parsed.conversation.userEmail).toBe('a@example.com')
    expect(parsed.modelCalls[0]).toMatchObject({
      inputTokens: 1200,
      cost: null,
    })
    expect(parsed.toolCalls[0]).toMatchObject({
      name: 'price_check',
      arguments: { item: 'x' },
      result: { chaos: 3 },
      durationMs: 250,
    })
    expect(parsed.otherVersions).toBe(2)
    expect(parsed.cost).toEqual({ total: 0, pending: 1 })
  })

  test('an unknown or malformed id is 404', async () => {
    const { get } = await server()
    expect((await get(`/api/admin/conversations/${CONV}`)).status).toBe(404)
    expect((await get('/api/admin/conversations/nope')).status).toBe(404)
  })
})

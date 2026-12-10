import { afterEach, describe, expect, test } from 'vitest'
import type { MemoryRow } from '@poe2/db/chat'
import { memoryEntrySchema } from '@poe2/shapes'
import type { ApiUser } from './api.ts'
import { memoryRoutes, type MemoryData } from './memory-routes.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const A: ApiUser = { id: 'user-a', role: 'member' }
const B: ApiUser = { id: 'user-b', role: 'member' }
const ID_1 = '0195f8a0-0000-7000-8000-000000000001'
const ID_2 = '0195f8a0-0000-7000-8000-000000000002'

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

function row(id: string, text: string, extra: Partial<MemoryRow> = {}) {
  return {
    id,
    text,
    conversationId: null,
    leagueId: null,
    league: null,
    leagueEnded: false,
    createdAt: new Date('2026-12-09T10:00:00Z'),
    ...extra,
  } satisfies MemoryRow
}

async function server(rows: Record<string, MemoryRow[]>) {
  const removed: string[] = []
  chat = await startTestChat<MemoryData>({
    routes: memoryRoutes(),
    context: user => ({
      memory: {
        list: () => Promise.resolve(rows[user.id] ?? []),
        remove: id => {
          const mine = rows[user.id] ?? []
          const found = mine.some(entry => entry.id === id)
          if (found) {
            rows[user.id] = mine.filter(entry => entry.id !== id)
            removed.push(id)
          }
          return Promise.resolve(found)
        },
      },
    }),
  })
  const call = async (
    user: ApiUser | undefined,
    method: string,
    path: string,
  ) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      method,
      headers: user ? asUser(user) : {},
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    }
  }
  return { call, removed }
}

describe('GET /api/memory', () => {
  test('lists the signed-in user memories in the shared shape', async () => {
    const { call } = await server({
      [A.id]: [
        row(ID_1, 'prefers melee'),
        row(ID_2, 'plays Dawn', { league: 'Dawn', leagueEnded: true }),
      ],
      [B.id]: [row('0195f8a0-0000-7000-8000-000000000003', 'theirs')],
    })
    const { status, body } = await call(A, 'GET', '/api/memory')
    expect(status).toBe(200)
    const list = memoryEntrySchema.array().parse(body)
    expect(list.map(entry => entry.text)).toEqual([
      'prefers melee',
      'plays Dawn',
    ])
    expect(list[1]).toMatchObject({ league: 'Dawn', leagueEnded: true })
  })

  test('answers an empty list for a user with no entries', async () => {
    const { call } = await server({})
    expect(await call(A, 'GET', '/api/memory')).toEqual({
      status: 200,
      body: [],
    })
  })

  test('answers 401 without a session', async () => {
    const { call } = await server({ [A.id]: [row(ID_1, 'x')] })
    expect((await call(undefined, 'GET', '/api/memory')).status).toBe(401)
  })
})

describe('DELETE /api/memory/:id', () => {
  test('removes the entry and answers 204; it is then absent from the list', async () => {
    const { call, removed } = await server({ [A.id]: [row(ID_1, 'x')] })
    expect((await call(A, 'DELETE', `/api/memory/${ID_1}`)).status).toBe(204)
    expect(removed).toEqual([ID_1])
    expect((await call(A, 'GET', '/api/memory')).body).toEqual([])
  })

  test("another user's id, an unknown id and a malformed id answer the same 404 and change nothing", async () => {
    const { call, removed } = await server({ [A.id]: [row(ID_1, 'x')] })
    const foreign = await call(B, 'DELETE', `/api/memory/${ID_1}`)
    const unknown = await call(B, 'DELETE', `/api/memory/${ID_2}`)
    const malformed = await call(B, 'DELETE', '/api/memory/not-an-id')
    expect(foreign.status).toBe(404)
    expect(unknown).toEqual(foreign)
    expect(malformed).toEqual(foreign)
    expect(removed).toEqual([])
  })

  test('answers 401 without a session', async () => {
    const { call, removed } = await server({ [A.id]: [row(ID_1, 'x')] })
    expect(
      (await call(undefined, 'DELETE', `/api/memory/${ID_1}`)).status,
    ).toBe(401)
    expect(removed).toEqual([])
  })
})

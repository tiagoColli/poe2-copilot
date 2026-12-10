import { afterEach, describe, expect, test } from 'vitest'
import { feedbackStateSchema } from '@poe2/shapes'
import type { ApiUser } from './api.ts'
import { feedbackRoutes, type FeedbackData } from './feedback-routes.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const A: ApiUser = { id: 'user-a', role: 'member' }
const B: ApiUser = { id: 'user-b', role: 'member' }
const CONV = '0195f8a0-0000-7000-8000-0000000000c1'
const OTHER_CONV = '0195f8a0-0000-7000-8000-0000000000c2'
const ANSWER = '0195f8a0-0000-7000-8000-0000000000a1'
const ANSWER_2 = '0195f8a0-0000-7000-8000-0000000000a2'
const USER_MSG = '0195f8a0-0000-7000-8000-0000000000b1'
const STREAMING = '0195f8a0-0000-7000-8000-0000000000a3'
const IN_OTHER = '0195f8a0-0000-7000-8000-0000000000a4'
const THEIRS = '0195f8a0-0000-7000-8000-0000000000a9'

type Msg = {
  userId: string
  conversationId: string
  role: 'user' | 'assistant'
  status: 'complete' | 'streaming'
  parts: unknown[]
}

const skillPart = {
  type: 'tool-load_skill',
  toolCallId: 'call_1',
  state: 'output-available',
  input: { name: 'trade' },
  output: { found: true, name: 'trade' },
}

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function server() {
  const msgs = new Map<string, Msg>([
    [
      ANSWER,
      {
        userId: A.id,
        conversationId: CONV,
        role: 'assistant',
        status: 'complete',
        parts: [skillPart],
      },
    ],
    [
      ANSWER_2,
      {
        userId: A.id,
        conversationId: CONV,
        role: 'assistant',
        status: 'complete',
        parts: [],
      },
    ],
    [
      USER_MSG,
      {
        userId: A.id,
        conversationId: CONV,
        role: 'user',
        status: 'complete',
        parts: [],
      },
    ],
    [
      STREAMING,
      {
        userId: A.id,
        conversationId: CONV,
        role: 'assistant',
        status: 'streaming',
        parts: [],
      },
    ],
    [
      IN_OTHER,
      {
        userId: A.id,
        conversationId: OTHER_CONV,
        role: 'assistant',
        status: 'complete',
        parts: [],
      },
    ],
    [
      THEIRS,
      {
        userId: B.id,
        conversationId: CONV,
        role: 'assistant',
        status: 'complete',
        parts: [],
      },
    ],
  ])
  const ratings = new Map<string, 'up' | 'down'>()
  const reports = new Map<
    string,
    {
      comment: string | null | undefined
      skills: readonly string[] | undefined
    }
  >()
  const writes: string[] = []
  const key = (user: string, id: string) => `${user}:${id}`
  chat = await startTestChat<FeedbackData>({
    routes: feedbackRoutes(),
    context: user => {
      const mine = (id: string) => {
        const m = msgs.get(id)
        return m?.userId === user.id ? m : undefined
      }
      return {
        messages: {
          head: id => {
            const m = mine(id)
            return Promise.resolve(
              m === undefined
                ? undefined
                : {
                    id,
                    conversationId: m.conversationId,
                    role: m.role,
                    status: m.status,
                  },
            )
          },
          get: id => {
            const m = mine(id)
            return Promise.resolve(
              m === undefined ? undefined : ({ ...m, id } as never),
            )
          },
        },
        feedback: {
          set: (id, rating) => {
            writes.push(`set ${id}`)
            ratings.set(key(user.id, id), rating)
            return Promise.resolve({} as never)
          },
          clear: id => {
            writes.push(`clear ${id}`)
            return Promise.resolve(ratings.delete(key(user.id, id)))
          },
          listForConversation: conversationId =>
            Promise.resolve(
              [...ratings.entries()].flatMap(([k, rating]) => {
                const [owner, id = ''] = k.split(':')
                return owner === user.id &&
                  msgs.get(id)?.conversationId === conversationId
                  ? [{ messageId: id, rating }]
                  : []
              }),
            ),
        },
        reports: {
          create: input => {
            const m = mine(input.messageId)
            if (m?.conversationId !== input.conversationId)
              return Promise.resolve(undefined)
            writes.push(`report ${input.messageId}`)
            const had = reports.has(key(user.id, input.messageId))
            reports.set(key(user.id, input.messageId), {
              comment: input.comment,
              skills: input.loadedSkills,
            })
            return Promise.resolve({ report: {} as never, created: !had })
          },
          listForConversation: conversationId =>
            Promise.resolve(
              [...reports.keys()].flatMap(k => {
                const [owner, id = ''] = k.split(':')
                return owner === user.id &&
                  msgs.get(id)?.conversationId === conversationId
                  ? [id]
                  : []
              }),
            ),
        },
      }
    },
  })
  const call = async (
    user: ApiUser | undefined,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      method,
      headers: {
        ...(user ? asUser(user) : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    }
  }
  return { call, ratings, reports, writes }
}

const rating = (conv: string, id: string) =>
  `/api/conversations/${conv}/messages/${id}/rating`
const report = (conv: string, id: string) =>
  `/api/conversations/${conv}/messages/${id}/report`

describe('rating routes', () => {
  test('PUT up, then down, keeps one rating and DELETE removes it', async () => {
    const { call, ratings } = await server()
    expect(
      (await call(A, 'PUT', rating(CONV, ANSWER), { rating: 'up' })).status,
    ).toBe(200)
    expect(
      (await call(A, 'PUT', rating(CONV, ANSWER), { rating: 'down' })).body,
    ).toEqual({ rating: 'down' })
    expect(ratings.get(`${A.id}:${ANSWER}`)).toBe('down')
    expect((await call(A, 'DELETE', rating(CONV, ANSWER))).status).toBe(204)
    expect(ratings.size).toBe(0)
  })

  test('DELETE with no rating is 204 and changes nothing', async () => {
    const { call, ratings } = await server()
    expect((await call(A, 'DELETE', rating(CONV, ANSWER))).status).toBe(204)
    expect(ratings.size).toBe(0)
  })

  test('the rating routes answer 404 for another user message, with the same body as an unknown id', async () => {
    const { call, writes } = await server()
    const theirs = await call(A, 'PUT', rating(CONV, THEIRS), { rating: 'up' })
    const unknown = await call(
      A,
      'PUT',
      rating(CONV, '0195f8a0-0000-7000-8000-0000000000ff'),
      { rating: 'up' },
    )
    expect(theirs).toEqual(unknown)
    expect(theirs.status).toBe(404)
    expect(theirs.body).toEqual({ error: 'not_found' })
    expect((await call(A, 'DELETE', rating(CONV, THEIRS))).status).toBe(404)
    expect(writes).toEqual([])
  })

  test('a message of the same user under another conversation is 404 and writes nothing', async () => {
    const { call, writes } = await server()
    expect(
      (await call(A, 'PUT', rating(CONV, IN_OTHER), { rating: 'up' })).status,
    ).toBe(404)
    expect((await call(A, 'POST', report(CONV, IN_OTHER), {})).status).toBe(404)
    expect(writes).toEqual([])
  })

  test('a user message is 400 wrong_message_role and a streaming answer is 409 message_streaming', async () => {
    const { call } = await server()
    expect(
      await call(A, 'PUT', rating(CONV, USER_MSG), { rating: 'up' }),
    ).toEqual({ status: 400, body: { error: 'wrong_message_role' } })
    expect(
      await call(A, 'PUT', rating(CONV, STREAMING), { rating: 'up' }),
    ).toEqual({ status: 409, body: { error: 'message_streaming' } })
    expect(await call(A, 'POST', report(CONV, USER_MSG), {})).toEqual({
      status: 400,
      body: { error: 'wrong_message_role' },
    })
    expect(await call(A, 'POST', report(CONV, STREAMING), {})).toEqual({
      status: 409,
      body: { error: 'message_streaming' },
    })
  })

  test('a bad rating body is 400 invalid_request', async () => {
    const { call } = await server()
    const bad = await call(A, 'PUT', rating(CONV, ANSWER), { rating: 'meh' })
    expect(bad.status).toBe(400)
    expect(bad.body).toMatchObject({ error: 'invalid_request' })
    expect((await call(A, 'PUT', rating(CONV, ANSWER), {})).status).toBe(400)
  })

  test('without a session every route is 401', async () => {
    const { call } = await server()
    expect(
      (await call(undefined, 'PUT', rating(CONV, ANSWER), { rating: 'up' }))
        .status,
    ).toBe(401)
    expect((await call(undefined, 'DELETE', rating(CONV, ANSWER))).status).toBe(
      401,
    )
    expect(
      (await call(undefined, 'POST', report(CONV, ANSWER), {})).status,
    ).toBe(401)
    expect(
      (await call(undefined, 'GET', `/api/conversations/${CONV}/feedback`))
        .status,
    ).toBe(401)
  })
})

describe('report route', () => {
  test('stores a report with a comment, then the same report again with a new comment', async () => {
    const { call, reports } = await server()
    const first = await call(A, 'POST', report(CONV, ANSWER), {
      comment: 'wrong price',
    })
    expect(first).toEqual({ status: 201, body: { reported: true } })
    const second = await call(A, 'POST', report(CONV, ANSWER), {
      comment: 'still wrong',
    })
    expect(second.status).toBe(200)
    expect(reports.size).toBe(1)
    expect(reports.get(`${A.id}:${ANSWER}`)?.comment).toBe('still wrong')
  })

  test('a report with no body is allowed', async () => {
    const { call } = await server()
    expect((await call(A, 'POST', report(CONV, ANSWER))).status).toBe(201)
  })

  test('a comment of 2,000 characters is accepted and 2,001 is 400', async () => {
    const { call } = await server()
    expect(
      (
        await call(A, 'POST', report(CONV, ANSWER), {
          comment: 'x'.repeat(2000),
        })
      ).status,
    ).toBe(201)
    const long = await call(A, 'POST', report(CONV, ANSWER_2), {
      comment: 'x'.repeat(2001),
    })
    expect(long.status).toBe(400)
    expect(long.body).toMatchObject({ error: 'invalid_request' })
  })

  test("a report's loaded skills come from a real tool-load_skill part", async () => {
    const { call, reports } = await server()
    await call(A, 'POST', report(CONV, ANSWER), {})
    await call(A, 'POST', report(CONV, ANSWER_2), {})
    expect(reports.get(`${A.id}:${ANSWER}`)?.skills).toEqual(['trade'])
    expect(reports.get(`${A.id}:${ANSWER_2}`)?.skills).toEqual([])
  })
})

describe('GET /api/conversations/:id/feedback', () => {
  test("returns the caller's ratings and reported ids only", async () => {
    const { call } = await server()
    await call(A, 'PUT', rating(CONV, ANSWER), { rating: 'up' })
    await call(A, 'PUT', rating(CONV, ANSWER_2), { rating: 'down' })
    await call(A, 'POST', report(CONV, ANSWER), {})
    await call(B, 'PUT', rating(CONV, THEIRS), { rating: 'up' })
    const { status, body } = await call(
      A,
      'GET',
      `/api/conversations/${CONV}/feedback`,
    )
    expect(status).toBe(200)
    const state = feedbackStateSchema.parse(body)
    expect(state.ratings).toEqual({ [ANSWER]: 'up', [ANSWER_2]: 'down' })
    expect(state.reported).toEqual([ANSWER])
  })

  test('a conversation with nothing rated answers empty lists', async () => {
    const { call } = await server()
    expect(
      (await call(A, 'GET', `/api/conversations/${OTHER_CONV}/feedback`)).body,
    ).toEqual({ ratings: {}, reported: [] })
  })
})

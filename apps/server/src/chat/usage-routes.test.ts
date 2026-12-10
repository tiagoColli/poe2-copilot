import { adminUsageSchema } from '@poe2/shapes'
import { afterEach, describe, expect, test } from 'vitest'
import type { ApiUser } from './api.ts'
import { createFakeStore } from './test-data.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'
import { usageRoutes, type UsageData } from './usage-routes.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const A: ApiUser = { id: 'user-a', role: 'member' }
const B: ApiUser = { id: 'user-b', role: 'member' }
const ADMIN: ApiUser = { id: 'admin-1', role: 'admin' }

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function server(admin?: UsageData['admin']) {
  const store = createFakeStore()
  chat = await startTestChat<UsageData>({
    routes: usageRoutes({
      caps: { dailyCap: 1, monthlyCap: 10 },
      messagesPerHour: 60,
      now: () => NOW,
    }),
    context: user => ({
      ...store.forUser(user.id),
      ...(user.role === 'admin' && admin && { admin }),
    }),
  })
  const get = async (user: ApiUser | undefined, path: string) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      headers: user ? asUser(user) : {},
    })
    return { status: response.status, body: (await response.json()) as unknown }
  }
  return { store, get }
}

describe('GET /api/usage', () => {
  test('answers the caller own spend today and this month, caps, resets and messages', async () => {
    const { store, get } = await server()
    store.addSpend(A.id, 0.25, new Date('2026-12-09T08:00:00Z'))
    store.addSpend(A.id, 2, new Date('2026-12-02T08:00:00Z'))
    store.addSpend(A.id, 7, new Date('2026-11-30T08:00:00Z'))
    store.addSpend(B.id, 5, new Date('2026-12-09T08:00:00Z'))
    store.addUserMessageAt(A.id, 'c', new Date('2026-12-09T11:30:00Z'))
    store.addUserMessageAt(A.id, 'c', new Date('2026-12-09T09:00:00Z'))
    const { status, body } = await get(A, '/api/usage')
    expect(status).toBe(200)
    expect(body).toEqual({
      spentToday: 0.25,
      spentMonth: 2.25,
      dailyCap: 1,
      monthlyCap: 10,
      dayResetsAt: '2026-12-10T00:00:00.000Z',
      monthResetsAt: '2027-01-01T00:00:00.000Z',
      messagesLastHour: 1,
      messagesPerHour: 60,
    })
  })

  test('a member with no calls gets zeros', async () => {
    const { get } = await server()
    expect((await get(B, '/api/usage')).body).toMatchObject({
      spentToday: 0,
      spentMonth: 0,
      messagesLastHour: 0,
    })
  })

  test('401 without a session', async () => {
    const { get } = await server()
    expect((await get(undefined, '/api/usage')).status).toBe(401)
  })
})

describe('GET /api/admin/usage', () => {
  const spent = (rows: [string | null, number][]) => () =>
    Promise.resolve(rows.map(([userId, amount]) => ({ userId, spent: amount })))

  test('a member gets 403', async () => {
    const { get } = await server()
    expect((await get(A, '/api/admin/usage')).status).toBe(403)
  })

  test('an admin gets every user, an unattributed bucket and totals', async () => {
    let call = 0
    const { get } = await server({
      spentByUser: () => {
        call += 1
        return spent(
          call === 1
            ? [
                ['user-b', 0.5],
                [null, 0.1],
              ]
            : [
                ['user-b', 3],
                ['user-a', 1],
                [null, 0.4],
              ],
        )()
      },
    })
    const { status, body } = await get(ADMIN, '/api/admin/usage')
    expect(status).toBe(200)
    expect(body).toMatchObject({
      dailyCap: 1,
      monthlyCap: 10,
      users: [
        { userId: 'user-a', spentToday: 0, spentMonth: 1 },
        { userId: 'user-b', spentToday: 0.5, spentMonth: 3 },
      ],
      unattributed: { spentToday: 0.1, spentMonth: 0.4 },
    })
    const total = (
      body as { total: { spentToday: number; spentMonth: number } }
    ).total
    expect(adminUsageSchema.safeParse(body).success).toBe(true)
    expect(total.spentToday).toBeCloseTo(0.6)
    expect(total.spentMonth).toBeCloseTo(4.4)
  })
})

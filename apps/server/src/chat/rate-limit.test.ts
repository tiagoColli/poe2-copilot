import { describe, expect, test } from 'vitest'
import { ApiError } from './api.ts'
import { messageRateGuard } from './rate-limit.ts'
import { createFakeStore } from './test-data.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const minutesAgo = (minutes: number, seconds = 0) =>
  new Date(NOW.getTime() - minutes * 60_000 - seconds * 1000)

function setup(limit = 60) {
  const store = createFakeStore()
  const guard = (userId = 'u1') =>
    messageRateGuard({ data: store.forUser(userId), limit, now: () => NOW })
  return { store, guard }
}

async function caught(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  return error as ApiError | undefined
}

function seed(
  store: ReturnType<typeof createFakeStore>,
  userId: string,
  count: number,
  at: Date,
  conversations = 1,
) {
  for (let index = 0; index < count; index += 1) {
    store.addUserMessageAt(userId, `c${String(index % conversations)}`, at)
  }
}

describe('messageRateGuard', () => {
  test('59 messages in the last hour are allowed, 60 are refused 429', async () => {
    const { store, guard } = setup()
    seed(store, 'u1', 59, minutesAgo(10))
    await expect(guard()()).resolves.toBeUndefined()
    seed(store, 'u1', 1, minutesAgo(10))
    const error = await caught(guard()())
    expect([error?.status, error?.code]).toEqual([429, 'rate_limited'])
  })

  test('Retry-After is when the oldest counted message leaves the window', async () => {
    const { store, guard } = setup()
    seed(store, 'u1', 59, minutesAgo(10))
    seed(store, 'u1', 1, minutesAgo(59, 30))
    expect((await caught(guard()()))?.retryAfterSeconds).toBe(30)
  })

  test('a message exactly one hour old is not counted', async () => {
    const { store, guard } = setup(1)
    seed(store, 'u1', 1, minutesAgo(60))
    await expect(guard()()).resolves.toBeUndefined()
  })

  test('only the user own messages count', async () => {
    const { store, guard } = setup()
    seed(store, 'u2', 60, minutesAgo(1))
    await expect(guard('u1')()).resolves.toBeUndefined()
  })

  test('messages spread over three conversations add up', async () => {
    const { store, guard } = setup()
    seed(store, 'u1', 60, minutesAgo(5), 3)
    expect((await caught(guard()()))?.status).toBe(429)
  })

  test('a limit of 1 refuses the second message', async () => {
    const { store, guard } = setup(1)
    seed(store, 'u1', 1, minutesAgo(1))
    expect((await caught(guard()()))?.status).toBe(429)
  })
})

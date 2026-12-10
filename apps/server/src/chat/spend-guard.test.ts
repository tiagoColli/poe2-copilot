import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { describe, expect, test, vi } from 'vitest'
import { ModelCallRefused } from './errors.ts'
import type { ModelCallRecord } from './model-guard.ts'
import { chatSpendGuard, USAGE_UNAVAILABLE_MESSAGE } from './spend-guard.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const caps = { dailyCap: 1, monthlyCap: 10 }

function record(costUsd: number | undefined): ModelCallRecord {
  return {
    attempt: 1,
    generationId: undefined,
    ended: 'finished',
    finishReason: 'tool-calls',
    inputTokens: 1,
    outputTokens: 1,
    cachedTokens: 0,
    costUsd,
    providerMetadata: undefined,
  }
}

function setup(spentToday: number, spentMonth = spentToday) {
  const out = capture()
  const logger = createLogger(
    { level: 'debug', nodeEnv: 'test', secrets: {} },
    out.stream,
  )
  const spentSince = vi.fn((since: Date) =>
    Promise.resolve(
      since.toISOString() === '2026-12-09T00:00:00.000Z'
        ? spentToday
        : spentMonth,
    ),
  )
  const guard = chatSpendGuard({
    spentSince,
    caps,
    now: () => NOW,
    logger,
    userId: 'u1',
  })
  return { guard, spentSince, out }
}

async function refusal(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ModelCallRefused)
  return error as ModelCallRefused
}

describe('chatSpendGuard', () => {
  test('passes the first call under the cap and refuses at the cap with the reset text and code', async () => {
    await expect(setup(0.99).guard.beforeModelCall()).resolves.toBeUndefined()
    const error = await refusal(setup(1).guard.beforeModelCall())
    expect(error.code).toBe('spend_cap')
    expect(error.message).toBe(
      "You have used today's $1.00 limit. It resets at 10 Dec 2026, 00:00 UTC.",
    )
  })

  test('a failing read refuses with usage_unavailable and logs the error', async () => {
    const { out } = setup(0)
    const guard = chatSpendGuard({
      spentSince: () => Promise.reject(new Error('db down')),
      caps,
      now: () => NOW,
      logger: createLogger(
        { level: 'debug', nodeEnv: 'test', secrets: {} },
        out.stream,
      ),
      userId: 'u1',
    })
    const error = await refusal(guard.beforeModelCall())
    expect([error.code, error.message]).toEqual([
      'usage_unavailable',
      USAGE_UNAVAILABLE_MESSAGE,
    ])
    expect(
      out.lines().some(line => line.msg === 'spend could not be read'),
    ).toBe(true)
  })

  test('a refusal is logged with the user and scope and never the text', async () => {
    const { guard, out } = setup(2)
    await refusal(guard.beforeModelCall())
    const line = out.lines().find(l => l.msg === 'spend cap refused a call')
    expect(line).toMatchObject({ userId: 'u1', scope: 'day' })
    expect(JSON.stringify(line)).not.toContain('resets at')
  })

  test('reads once per turn and adds each call cost: the third check sees the first two', async () => {
    const { guard, spentSince } = setup(0.5)
    await guard.beforeModelCall()
    guard.afterModelCall(record(0.3))
    await guard.beforeModelCall()
    guard.afterModelCall(record(undefined))
    await guard.beforeModelCall()
    guard.afterModelCall(record(0.2))
    expect(spentSince).toHaveBeenCalledTimes(2)
    await refusal(guard.beforeModelCall())
  })

  test('a zero-delay tool: the next check counts the call that just finished', async () => {
    const { guard } = setup(0.9)
    await guard.beforeModelCall()
    guard.afterModelCall(record(0.2))
    await refusal(guard.beforeModelCall())
  })
})

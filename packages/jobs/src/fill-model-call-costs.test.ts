import { fillModelCall, modelCallsMissingCost } from '@poe2/db/system'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { fillModelCallCostsJob } from './fill-model-call-costs.ts'
import { jobs } from './index.ts'
import { testJobContext } from './test-context.ts'

vi.mock('@poe2/db/system', () => ({
  modelCallsMissingCost: vi.fn(),
  fillModelCall: vi.fn(() => Promise.resolve()),
}))

afterEach(() => {
  vi.mocked(modelCallsMissingCost).mockReset()
  vi.mocked(fillModelCall).mockClear()
})

const db = { fake: true } as never

function run(lookup: (id: string) => Promise<unknown>) {
  const ctx = testJobContext({
    db,
    model: {
      stream: vi.fn(),
      generate: vi.fn(),
      lookupGeneration: vi.fn(lookup) as never,
    },
  })
  return { ctx, done: () => fillModelCallCostsJob.handler({}, ctx) }
}

describe('fill-model-call-costs', () => {
  test('is a ten-minute cron job in the job list', () => {
    expect(fillModelCallCostsJob.cron).toBe('*/10 * * * *')
    expect(jobs.get('fill-model-call-costs')).toBe(fillModelCallCostsJob)
  })

  test('the later fill: writes the cost, tokens and provider of a stopped call', async () => {
    vi.mocked(modelCallsMissingCost).mockResolvedValue([
      { id: 'row-1', generationId: 'gen-1' },
    ])
    const { done } = run(() =>
      Promise.resolve({
        found: true,
        costUsd: 0.0001374,
        cancelled: true,
        inputTokens: 20,
        outputTokens: 3,
        cachedTokens: 0,
        provider: 'Anthropic',
      }),
    )
    expect(await done()).toEqual({
      fetched: 1,
      filled: 1,
      skipped: 0,
      failed: 0,
    })
    expect(vi.mocked(fillModelCall).mock.calls).toEqual([
      [
        db,
        'row-1',
        {
          cost: 0.0001374,
          cancelled: true,
          inputTokens: 20,
          outputTokens: 3,
          cachedTokens: 0,
          provider: 'Anthropic',
        },
      ],
    ])
  })

  test('a record that is not found leaves the row and counts it as skipped', async () => {
    vi.mocked(modelCallsMissingCost).mockResolvedValue([
      { id: 'row-1', generationId: 'gen-1' },
    ])
    const { done } = run(() => Promise.resolve({ found: false }))
    expect(await done()).toEqual({
      fetched: 1,
      filled: 0,
      skipped: 1,
      failed: 0,
    })
    expect(fillModelCall).not.toHaveBeenCalled()
  })

  test('a run where every lookup fails fails, after trying each row', async () => {
    vi.mocked(modelCallsMissingCost).mockResolvedValue([
      { id: 'a', generationId: 'ga' },
      { id: 'b', generationId: 'gb' },
    ])
    const lookup = vi.fn(() => Promise.reject(new Error('401')))
    const { done } = run(lookup)
    await expect(done()).rejects.toThrow('401')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  test('one failing lookup does not stop the rows after it', async () => {
    vi.mocked(modelCallsMissingCost).mockResolvedValue([
      { id: 'a', generationId: 'ga' },
      { id: 'b', generationId: 'gb' },
    ])
    const { done } = run(id =>
      id === 'ga'
        ? Promise.reject(new Error('429'))
        : Promise.resolve({
            found: true,
            costUsd: 0.01,
            cancelled: false,
          }),
    )
    expect(await done()).toEqual({
      fetched: 2,
      filled: 1,
      skipped: 0,
      failed: 1,
    })
    expect(vi.mocked(fillModelCall).mock.calls.map(c => c[1])).toEqual(['b'])
  })

  test('the lookup uses the model client in the context', async () => {
    vi.mocked(modelCallsMissingCost).mockResolvedValue([])
    const { done } = run(() => Promise.resolve({ found: false }))
    expect(await done()).toEqual({
      fetched: 0,
      filled: 0,
      skipped: 0,
      failed: 0,
    })
  })
})

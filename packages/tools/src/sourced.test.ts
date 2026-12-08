import { poeNinja, SourceSchemaError, type SourceResult } from '@poe2/sources'
import { describe, expect, test, vi } from 'vitest'
import { fetchSourced } from './sourced.ts'
import { testToolContext } from './test-context.ts'

type Leagues = { id: string; name: string }[]

function resultOf(
  data: Leagues,
  cache: 'hit' | 'miss' = 'miss',
): SourceResult<Leagues> {
  return {
    data,
    body: Buffer.from('[]'),
    fetchedAt: new Date('2026-12-07T10:00:00Z'),
    cache,
  }
}

function contextWith(fetch: () => Promise<unknown>) {
  const spy = vi.fn(fetch)
  const ctx = testToolContext({
    sources: { ...testToolContext().sources, fetch: spy as never },
  })
  return { ctx, spy }
}

describe('fetchSourced', () => {
  test('fetchSourced returns the data and stamps the adapter name, the endpoint and fetchedAt as ISO', async () => {
    const data = [{ id: 'a', name: 'A' }]
    const { ctx, spy } = contextWith(() => Promise.resolve(resultOf(data)))
    expect(await fetchSourced(ctx, poeNinja, 'leagues', {})).toEqual({
      data,
      source: {
        name: 'poe-ninja',
        endpoint: 'leagues',
        fetchedAt: '2026-12-07T10:00:00.000Z',
      },
    })
    expect(spy.mock.calls).toEqual([[poeNinja, 'leagues', {}]])
  })

  test('fetchSourced lets a source error reach the caller unwrapped', async () => {
    const error = new SourceSchemaError({
      source: 'poe-ninja',
      endpoint: 'leagues',
      url: 'https://poe.ninja/poe2/api/economy/leagues',
      fetchedAt: new Date(0),
      cache: 'miss',
      issues: [],
    })
    const { ctx } = contextWith(() => Promise.reject(error))
    await expect(fetchSourced(ctx, poeNinja, 'leagues', {})).rejects.toBe(error)
  })

  test('fetchSourced stamps no cache status', async () => {
    const { ctx } = contextWith(() => Promise.resolve(resultOf([], 'hit')))
    const { source } = await fetchSourced(ctx, poeNinja, 'leagues', {})
    expect(Object.keys(source)).toEqual(['name', 'endpoint', 'fetchedAt'])
  })
})

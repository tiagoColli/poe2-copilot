import { SourceResponseError, type Sources } from '@poe2/sources'
import { describe, expect, test, vi } from 'vitest'
import { createModelClient } from './client.ts'
import { ModelUnavailableError } from './errors.ts'
import { baseConfig, KEY, testLogger } from './test-support.ts'

const RECORD = {
  id: 'gen-1',
  total_cost: 0.0001374,
  cancelled: true,
  tokens_prompt: 44,
  tokens_completion: 260,
  native_tokens_cached: 0,
  provider_name: 'Anthropic',
}

function sourcesAnswering(answer: () => Promise<unknown>) {
  const fetch = vi.fn(answer)
  const sources = {
    fetch,
    fetchRaw: () => Promise.reject(new Error('unused')),
    parse: () => {
      throw new Error('unused')
    },
  } as unknown as Sources<'openrouter'>
  return { sources, fetch }
}

function clientWith(sources: Sources<'openrouter'>, key: string | null = KEY) {
  return createModelClient({
    config: { ...baseConfig, OPENROUTER_API_KEY: key ?? undefined },
    logger: testLogger().logger,
    sources,
  })
}

function sourceError(status: number) {
  return new SourceResponseError({
    source: 'openrouter',
    endpoint: 'generation',
    url: 'https://openrouter.ai/api/v1/generation?id=gen-1',
    status,
    body: '',
  })
}

describe('lookupGeneration', () => {
  test('a record without a cost is not found, not free', async () => {
    const { sources } = sourcesAnswering(() =>
      Promise.resolve({ data: { data: { ...RECORD, total_cost: null } } }),
    )
    expect(await clientWith(sources).lookupGeneration('gen-1')).toEqual({
      found: false,
    })
  })

  test('asks the generation endpoint with the bearer header and returns cost, tokens and provider', async () => {
    const { sources, fetch } = sourcesAnswering(() =>
      Promise.resolve({ data: { data: RECORD } }),
    )
    const found = await clientWith(sources).lookupGeneration('gen-1')
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'openrouter' }),
      'generation',
      { id: 'gen-1' },
      { headers: { authorization: `Bearer ${KEY}` } },
    )
    expect(found).toEqual({
      found: true,
      costUsd: 0.0001374,
      cancelled: true,
      inputTokens: 44,
      outputTokens: 260,
      cachedTokens: 0,
      provider: 'Anthropic',
    })
  })

  test('a 404 is not found', async () => {
    const { sources } = sourcesAnswering(() => Promise.reject(sourceError(404)))
    expect(await clientWith(sources).lookupGeneration('gen-1')).toEqual({
      found: false,
    })
  })

  test.each([401, 403])('a %i throws', async status => {
    const { sources } = sourcesAnswering(() =>
      Promise.reject(sourceError(status)),
    )
    await expect(clientWith(sources).lookupGeneration('gen-1')).rejects.toThrow(
      SourceResponseError,
    )
  })

  test('without a key it throws ModelUnavailableError and asks nothing', async () => {
    const { sources, fetch } = sourcesAnswering(() => Promise.resolve({}))
    await expect(
      clientWith(sources, null).lookupGeneration('gen-1'),
    ).rejects.toThrow(ModelUnavailableError)
    expect(fetch).not.toHaveBeenCalled()
  })
})

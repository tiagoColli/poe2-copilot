import { poeNinja } from '@poe2/sources'
import { describe, expect, test, vi } from 'vitest'
import { economyLeagues } from './economy-leagues.ts'
import { registry } from './index.ts'
import { testToolContext } from './test-context.ts'

const LEAGUES = [
  { id: 'b-id', name: 'B', extra: 1 },
  { id: 'a-id', name: 'A', extra: 2 },
  { id: 'c-id', name: 'C', extra: 3 },
]

function context() {
  const fetch = vi.fn(() =>
    Promise.resolve({
      data: LEAGUES,
      body: Buffer.alloc(0),
      fetchedAt: new Date('2026-12-07T10:00:00Z'),
      cache: 'miss',
    }),
  )
  const ctx = testToolContext({
    sources: { ...testToolContext().sources, fetch: fetch as never },
  })
  return { ctx, fetch }
}

const STAMP = {
  name: 'poe-ninja',
  endpoint: 'leagues',
  fetchedAt: '2026-12-07T10:00:00.000Z',
}

describe('economy_leagues', () => {
  test("economy_leagues returns poe.ninja's leagues in order and one sources entry for poe-ninja leagues", async () => {
    const { ctx, fetch } = context()
    expect(await registry.call('economy_leagues', {}, ctx)).toEqual({
      kind: 'ok',
      value: {
        leagues: [
          { id: 'b-id', name: 'B' },
          { id: 'a-id', name: 'A' },
          { id: 'c-id', name: 'C' },
        ],
        sources: [STAMP],
        origins: [{ source: 'poe-ninja', fetchedAt: STAMP.fetchedAt }],
      },
    })
    expect(fetch.mock.calls).toEqual([[poeNinja, 'leagues', {}]])
  })

  test('economy_leagues result parses with its output schema', async () => {
    const { ctx } = context()
    const result = await registry.call('economy_leagues', {}, ctx)
    expect(
      result.kind === 'ok' && economyLeagues.output.parse(result.value),
    ).toBeTruthy()
  })

  test('economy_leagues takes no input and ignores extra keys', async () => {
    const { ctx } = context()
    for (const input of [{}, { league: 'x' }]) {
      expect((await registry.call('economy_leagues', input, ctx)).kind).toBe(
        'ok',
      )
    }
  })

  test('economy_leagues answers without a database', async () => {
    const { ctx } = context()
    expect(ctx.db).toBeUndefined()
    expect((await registry.call('economy_leagues', {}, ctx)).kind).toBe('ok')
  })

  test('economy_leagues is named and points at league_state', () => {
    expect(economyLeagues.name).toBe('economy_leagues')
    expect(economyLeagues.description).toContain('league_state')
    expect(registry.get('economy_leagues')?.name).toBe('economy_leagues')
  })
})

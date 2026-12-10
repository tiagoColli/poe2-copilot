import { originSchema } from '@poe2/shapes'
import { describe, expect, test } from 'vitest'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { leagueOrigin, leagueState } from './league-state.ts'
import { testToolContext } from './test-context.ts'

describe('league_state without a database', () => {
  test('needs the database', async () => {
    await expect(
      registry.call('league_state', {}, testToolContext()),
    ).rejects.toBeInstanceOf(ToolError)
  })

  test.each([[''], ['x'.repeat(201)]])(
    'refuses a league name of %j characters',
    async league => {
      const result = await registry.call(
        'league_state',
        { league },
        testToolContext(),
      )
      expect(result.kind).toBe('invalid_input')
    },
  )

  test('is registered with an optional league in its schema', () => {
    const tool = registry.get('league_state')
    expect(tool?.name).toBe(leagueState.name)
    expect(tool?.jsonSchema).toMatchObject({
      type: 'object',
      properties: { league: { type: 'string', minLength: 1, maxLength: 200 } },
    })
    expect(tool?.jsonSchema).not.toHaveProperty('required')
  })
})

const SEEN = new Date('2026-09-01T10:00:00.000Z')
const STATE = {
  id: '0195f8a0-0000-7000-8000-000000000001',
  name: 'Forbidden Rites',
  realm: 'poe2',
  active: true,
  hardcore: false,
  startsAt: new Date('2026-09-04T20:00:00.000Z'),
  startsAtEstimated: false,
  gameVersion: '0.5.5',
  importedAt: SEEN,
}

describe('leagueOrigin', () => {
  test('league_state returns its origin in the shared shape', () => {
    const origin = leagueOrigin(STATE)
    expect(origin).toEqual({
      source: 'league list',
      importedAt: '2026-09-01T10:00:00.000Z',
      league: 'Forbidden Rites',
    })
    expect(originSchema.safeParse(origin).success).toBe(true)
  })

  test('the origin claims neither poe.ninja nor a game version', () => {
    const origin = leagueOrigin({ ...STATE, active: false })
    expect(origin?.source).not.toBe('poe-ninja')
    expect(origin).not.toHaveProperty('gameVersion')
  })

  test('an estimated start date is marked unreviewed', () => {
    expect(leagueOrigin({ ...STATE, startsAtEstimated: true })?.status).toBe(
      'unreviewed',
    )
    expect(leagueOrigin({ ...STATE, startsAt: null })?.status).toBe(
      'unreviewed',
    )
  })

  test('a manually dated league is not marked unreviewed', () => {
    expect(leagueOrigin(STATE)).not.toHaveProperty('status')
  })

  test('a league no source ever listed has no origin', () => {
    expect(leagueOrigin({ ...STATE, importedAt: null })).toBeUndefined()
  })
})

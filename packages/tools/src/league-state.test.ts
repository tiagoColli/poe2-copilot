import { describe, expect, test } from 'vitest'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { leagueState } from './league-state.ts'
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

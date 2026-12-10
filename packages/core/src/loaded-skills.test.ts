import { describe, expect, test } from 'vitest'
import { LOAD_SKILL_TOOL, loadedSkills } from './loaded-skills.ts'

const loaded = (name: string) => ({
  type: `tool-${LOAD_SKILL_TOOL}`,
  state: 'output-available',
  input: { name },
  output: { name, found: true, instructions: 'text', available: [] },
})

describe('loadedSkills', () => {
  test('loadedSkills lists the specialists a turn loaded', () => {
    expect(
      loadedSkills([
        { type: 'text', text: 'hi' },
        loaded('economy'),
        { type: 'tool-ping', state: 'output-available', output: {} },
        loaded('price-check'),
        loaded('economy'),
      ]),
    ).toEqual(['economy', 'price-check'])
  })

  test('loadedSkills lists none when the name was unknown or the call failed', () => {
    expect(
      loadedSkills([
        {
          ...loaded('nope'),
          output: { name: 'nope', found: false, available: ['economy'] },
        },
        { ...loaded('economy'), state: 'output-error', output: undefined },
        { ...loaded('economy'), state: 'input-available', output: undefined },
      ]),
    ).toEqual([])
  })
})

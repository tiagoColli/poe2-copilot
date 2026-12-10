import { createRegistry, registry, type Tool } from '@poe2/tools'
import { describe, expect, test } from 'vitest'
import { DECOY_ANSWER, withDecoys } from './decoys.ts'
import { testToolContext } from '@poe2/tools/testing'

const ping = registry.get('ping')
if (ping === undefined) throw new Error('no ping tool')
const real: Tool[] = [ping]

describe('withDecoys', () => {
  test('builds 10 and 30 tools in a fixed order without a name clash', () => {
    const ten = withDecoys(real, 10)
    const thirty = withDecoys(real, 30)
    expect(ten).toHaveLength(10)
    expect(thirty).toHaveLength(30)
    expect(ten[0]?.name).toBe('ping')
    expect(withDecoys(real, 10).map(tool => tool.name)).toEqual(
      ten.map(tool => tool.name),
    )
    expect(new Set(thirty.map(tool => tool.name)).size).toBe(30)
    for (const tool of thirty) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    }
    expect(() => createRegistry(thirty)).not.toThrow()
  })

  test('a real list longer than the size throws naming the size', () => {
    expect(() => withDecoys(real, 0)).toThrow(/list of 0/)
  })

  test('a decoy answers "not available in this run" with no origins', async () => {
    const decoyRegistry = createRegistry(withDecoys(real, 3))
    const result = await decoyRegistry.call(
      'item_base_lookup',
      { query: 'x' },
      testToolContext(),
    )
    expect(result).toEqual({
      kind: 'ok',
      value: { message: DECOY_ANSWER, origins: [] },
    })
  })
})

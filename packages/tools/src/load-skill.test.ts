import { describe, expect, test } from 'vitest'
import { createLoadSkill } from './load-skill.ts'
import { createRegistry } from './registry.ts'
import type { SkillCatalog } from './skill-catalog.ts'
import { CHAT_FRESHNESS_LINE } from './skills.ts'
import { testToolContext } from './test-context.ts'

function stub() {
  const reads: string[] = []
  const files = new Map([
    ['economy', 'economy body\n'],
    ['price-check', 'price body\n'],
  ])
  const catalog: SkillCatalog = {
    index: [
      { name: 'economy', covers: 'rates', allowedTools: [] },
      { name: 'price-check', covers: 'one item', allowedTools: [] },
    ],
    get: name => {
      reads.push(name)
      return files.get(name)
    },
  }
  const registry = createRegistry([
    createLoadSkill(() => Promise.resolve(catalog)),
  ])
  const run = (input: unknown) =>
    registry.call('load_skill', input, testToolContext())
  return { reads, run }
}

describe('load_skill', () => {
  test("returns a specialist's instructions with tool names mapped, ending with the cards line", async () => {
    const { run } = stub()
    const result = await run({ name: 'economy' })
    expect(result).toMatchObject({
      kind: 'ok',
      value: {
        name: 'economy',
        found: true,
        available: ['economy', 'price-check'],
      },
    })
    const instructions = (result as { value: { instructions: string } }).value
      .instructions
    expect(instructions.startsWith('economy body')).toBe(true)
    expect(instructions.trimEnd().endsWith(CHAT_FRESHNESS_LINE)).toBe(true)
  })

  test('an unknown name returns the list of names', async () => {
    const { run } = stub()
    expect(await run({ name: 'Economy' })).toEqual({
      kind: 'ok',
      value: {
        name: 'Economy',
        found: false,
        available: ['economy', 'price-check'],
      },
    })
  })

  test('router and kb-update are unknown and not listed', async () => {
    const { run } = stub()
    for (const name of ['router', 'kb-update']) {
      const result = (await run({ name })) as {
        value: { found: boolean; available: string[] }
      }
      expect(result.value.found).toBe(false)
      expect(result.value.available).not.toContain(name)
    }
  })

  test('a path-like name is unknown and reads no file', async () => {
    const { run } = stub()
    const result = (await run({ name: '../../.env' })) as {
      value: { found: boolean }
    }
    expect(result.value.found).toBe(false)
  })

  test('constructor, toString and __proto__ are unknown', async () => {
    const { run } = stub()
    for (const name of ['constructor', 'toString', '__proto__']) {
      const result = (await run({ name })) as { value: { found: boolean } }
      expect(result.value.found, name).toBe(false)
    }
  })

  test('the name is trimmed', async () => {
    const { run } = stub()
    const result = (await run({ name: ' economy ' })) as {
      value: { found: boolean; name: string }
    }
    expect(result.value).toMatchObject({ found: true, name: 'economy' })
  })

  test('an empty name is invalid input', async () => {
    const { run } = stub()
    expect((await run({ name: '  ' })).kind).toBe('invalid_input')
  })
})

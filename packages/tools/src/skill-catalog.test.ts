import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  CHAT_EXCLUDED,
  SKILLS_DIR,
  SkillCatalogError,
  defaultSkillCatalog,
  loadSkillCatalog,
} from './skill-catalog.ts'
import { readRouterTable, splitFrontmatter } from './skills.ts'
import { readFileSync } from 'node:fs'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'skills-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const ROUTER = `---
name: router
description: Entry.
---

| Subject | Covers | Sources it will use |
| --- | --- | --- |
| economy | rates and trends | poe2scout |
| price-check | one item | trade site |
| kb-update | add a fact | KB |
`

async function skill(name: string, text: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true })
  await writeFile(join(dir, name, 'SKILL.md'), text)
}

const ECONOMY = `---
name: economy
description: Economy.
allowed-tools: mcp__poe2__ping mcp__poe2__league_state, Skill
---

# economy

\`ping\` on the \`poe2\` server (\`mcp__poe2__ping\`).
`

async function build(): Promise<void> {
  await skill('router', ROUTER)
  await skill('economy', ECONOMY)
  await skill(
    'price-check',
    '---\nname: price-check\ndescription: x\n---\nbody\n',
  )
}

describe('loadSkillCatalog', () => {
  test('the index holds the router rows except router and kb-update, in table order', async () => {
    await build()
    const catalog = await loadSkillCatalog(dir)
    expect(catalog.index.map(entry => entry.name)).toEqual([
      'economy',
      'price-check',
    ])
    expect(catalog.index.map(entry => entry.covers)).toEqual([
      'rates and trends',
      'one item',
    ])
  })

  test("the real folder's index is the real router's rows minus router and kb-update, with their Covers text", async () => {
    const root = findRepoRoot(import.meta.dirname) ?? ''
    const real = join(root, SKILLS_DIR)
    const router = splitFrontmatter(
      readFileSync(join(real, 'router', 'SKILL.md'), 'utf8'),
    ).body
    const table = readRouterTable(router)
    if ('error' in table) throw new Error(table.error)
    const expected = table.rows
      .filter(row => !CHAT_EXCLUDED.includes(row.subject))
      .map(row => ({ name: row.subject, covers: row.covers }))
    const catalog = await loadSkillCatalog(real)
    expect(catalog.index.map(({ name, covers }) => ({ name, covers }))).toEqual(
      expected,
    )
    expect(expected.length).toBeGreaterThan(0)
  })

  test('each index entry carries its mapped allowed tools', async () => {
    await build()
    const catalog = await loadSkillCatalog(dir)
    expect(catalog.index[0]?.allowedTools).toEqual(['ping', 'league_state'])
    expect(catalog.index[1]?.allowedTools).toEqual([])
  })

  test('loading fails, naming the file, when a specialist in the index has no SKILL.md', async () => {
    await skill('router', ROUTER)
    await skill('economy', ECONOMY)
    const failure = await loadSkillCatalog(dir).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(SkillCatalogError)
    expect((failure as Error).message).toContain(
      'agent/skills/price-check/SKILL.md',
    )
  })

  test('loading fails when the router has no usable table', async () => {
    await skill('router', '---\nname: router\ndescription: x\n---\nno table\n')
    await expect(loadSkillCatalog(dir)).rejects.toThrow(/0 tables/)
  })

  test('get returns the body without frontmatter and with tool names mapped', async () => {
    await build()
    const catalog = await loadSkillCatalog(dir)
    const body = catalog.get('economy') ?? ''
    expect(body).not.toContain('allowed-tools')
    expect(body).toContain('# economy')
    expect(body).toContain('`ping` on the `poe2` server.')
    expect(body).not.toContain('mcp__poe2__')
  })

  test('get answers only indexed names', async () => {
    await build()
    await skill(
      'kb-update',
      '---\nname: kb-update\ndescription: x\n---\nbody\n',
    )
    const catalog = await loadSkillCatalog(dir)
    for (const name of [
      'router',
      'kb-update',
      'nope',
      '../router',
      'constructor',
    ]) {
      expect(catalog.get(name)).toBeUndefined()
    }
  })

  test('a missing kb-update file does not stop loading', async () => {
    await build()
    await expect(loadSkillCatalog(dir)).resolves.toBeDefined()
  })
})

describe('defaultSkillCatalog', () => {
  test("defaultSkillCatalog reads this repo's agent/skills and is loaded once", async () => {
    const first = await defaultSkillCatalog()
    expect(first.index.map(entry => entry.name)).toContain('economy')
    expect(await defaultSkillCatalog()).toBe(first)
  })
})

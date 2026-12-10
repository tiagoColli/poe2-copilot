import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import YAML from 'yaml'
import { mapToolNames, readRouterTable, splitFrontmatter } from './skills.ts'

export const SKILLS_DIR = 'agent/skills'

/** Rows of the router table the chat never loads: the router itself and the KB writer. */
export const CHAT_EXCLUDED: readonly string[] = ['router', 'kb-update']

export type SkillEntry = {
  name: string
  /** The router row's Covers text. */
  covers: string
  /** Registry names from the skill's `allowed-tools`. */
  allowedTools: string[]
}

export type SkillCatalog = {
  /** The specialists the chat offers, in the router's table order. */
  index: readonly SkillEntry[]
  /** The body of an indexed specialist, tool names mapped; undefined for any other name. */
  get(name: string): string | undefined
}

export class SkillCatalogError extends Error {
  override name = 'SkillCatalogError'
}

const PREFIX = 'mcp__poe2__'

function allowedToolsOf(yaml: string | undefined, file: string): string[] {
  if (yaml === undefined) return []
  let raw: unknown
  try {
    raw = YAML.parse(yaml)
  } catch (error) {
    throw new SkillCatalogError(
      `${file}: invalid frontmatter (${String(error)})`,
    )
  }
  const value =
    typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)['allowed-tools']
      : undefined
  let list: unknown[] = []
  if (typeof value === 'string') list = value.split(/[\s,]+/)
  else if (Array.isArray(value)) list = value
  return list.flatMap(tool =>
    typeof tool === 'string' && tool.startsWith(PREFIX)
      ? [tool.slice(PREFIX.length)]
      : [],
  )
}

async function readSkill(dir: string, name: string): Promise<string> {
  const label = `${SKILLS_DIR}/${name}/SKILL.md`
  try {
    return await readFile(join(dir, name, 'SKILL.md'), 'utf8')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : ''
    throw new SkillCatalogError(
      code === 'ENOENT'
        ? `${label} is missing, and the router lists "${name}"`
        : `${label} cannot be read (${String(code)})`,
    )
  }
}

/** Reads the router and every skill it offers; a broken folder throws and names the problem. */
export async function loadSkillCatalog(dir: string): Promise<SkillCatalog> {
  const router = splitFrontmatter(await readSkill(dir, 'router')).body
  const table = readRouterTable(router)
  if ('error' in table) {
    throw new SkillCatalogError(`${SKILLS_DIR}/router/SKILL.md: ${table.error}`)
  }
  const index: SkillEntry[] = []
  const bodies = new Map<string, string>()
  for (const row of table.rows) {
    if (CHAT_EXCLUDED.includes(row.subject)) continue
    const file = `${SKILLS_DIR}/${row.subject}/SKILL.md`
    const { yaml, body } = splitFrontmatter(await readSkill(dir, row.subject))
    index.push({
      name: row.subject,
      covers: row.covers,
      allowedTools: allowedToolsOf(yaml, file),
    })
    bodies.set(row.subject, mapToolNames(body))
  }
  return { index, get: name => bodies.get(name) }
}

let loaded: Promise<SkillCatalog> | undefined

/** The catalog of this repository's `agent/skills`, read once. */
export function defaultSkillCatalog(): Promise<SkillCatalog> {
  if (loaded === undefined) {
    const root = findRepoRoot(import.meta.dirname)
    loaded =
      root === undefined
        ? Promise.reject(
            new SkillCatalogError('the repository root was not found'),
          )
        : loadSkillCatalog(join(root, SKILLS_DIR))
    loaded.catch(() => {
      loaded = undefined
    })
  }
  return loaded
}

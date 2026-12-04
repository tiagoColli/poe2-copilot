import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Lexer, type Token, type Tokens } from 'marked'
import YAML from 'yaml'
import { z } from 'zod'

export const MARKETPLACE = '.claude-plugin/marketplace.json'
export const PLUGIN = 'agent/.claude-plugin/plugin.json'
export const MCP = '.mcp.json'
export const SKILLS = 'agent/skills'
export const ROUTER = 'router'
export const SECTIONS = [
  'Answers',
  'Does not answer',
  'Tools',
  'Trusted sources',
  'Freshness',
  'Steps',
] as const
export const ROUTER_HEADER = ['Subject', 'Covers', 'Sources it will use']

export type RuleId =
  | 'manifest'
  | 'skill-file'
  | 'frontmatter'
  | 'allowed-tools'
  | 'router-table'
  | 'sections'
  | 'trusted-sources'

export type Problem = { rule: RuleId; file: string; message: string }

export type AgentTree = { files: Map<string, string>; skillDirs: string[] }

export type RouterRow = { subject: string; sources: string[] }

export function skillFile(dir: string): string {
  return `${SKILLS}/${dir}/SKILL.md`
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function loadAgent(repoRoot: string): AgentTree {
  const files = new Map<string, string>()
  const read = (path: string) => {
    try {
      files.set(path, readFileSync(join(repoRoot, path), 'utf8'))
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }

  read(MARKETPLACE)
  read(PLUGIN)
  read(MCP)
  let skillDirs: string[] = []
  try {
    skillDirs = readdirSync(join(repoRoot, SKILLS), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  for (const dir of skillDirs) read(skillFile(dir))
  return { files, skillDirs }
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/

export function splitFrontmatter(text: string): {
  yaml: string | undefined
  body: string
} {
  const normalized = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  const match = FRONTMATTER.exec(normalized)
  if (match === null) return { yaml: undefined, body: normalized }
  return { yaml: match[1], body: normalized.slice(match[0].length) }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const marketplaceSchema = z.object({
  name: z.string(),
  plugins: z.array(z.object({ name: z.string(), source: z.unknown() })),
})
const pluginSchema = z.object({ name: z.string() })
const mcpSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) })
const frontmatterSchema = z.object({
  name: z.string(),
  description: z.string().trim().min(1),
  'allowed-tools': z.union([z.string(), z.array(z.string())]).optional(),
})

function checkMarketplace(text: string | undefined): string | undefined {
  if (text === undefined) return 'file is missing'
  const parsed = marketplaceSchema.safeParse(parseJson(text))
  if (!parsed.success) return 'not a marketplace with a plugins list'
  const { name, plugins } = parsed.data
  if (name !== 'poe2-copilot')
    return 'the marketplace must be named poe2-copilot'
  if (plugins.length !== 1) {
    return `lists ${String(plugins.length)} plugins; expected only poe2`
  }
  const [plugin] = plugins
  if (plugin?.name !== 'poe2') return 'the plugin must be named poe2'
  if (plugin.source !== './agent') return 'the plugin source must be ./agent'
  return undefined
}

function checkPlugin(text: string | undefined): string | undefined {
  if (text === undefined) return 'file is missing'
  const parsed = pluginSchema.safeParse(parseJson(text))
  if (!parsed.success) return 'not a plugin manifest with a name'
  if (parsed.data.name !== 'poe2') return 'the plugin must be named poe2'
  return undefined
}

function checkMcp(text: string | undefined): string | undefined {
  if (text === undefined) return 'file is missing'
  const parsed = mcpSchema.safeParse(parseJson(text))
  if (!parsed.success) return 'not an MCP config with mcpServers'
  if (!('poe2' in parsed.data.mcpServers)) {
    return 'no server named poe2, so mcp__poe2__* tools do not exist'
  }
  return undefined
}

type Frontmatter = z.infer<typeof frontmatterSchema>

function parseFrontmatter(
  yaml: string | undefined,
  dir: string,
): { data: Frontmatter } | { error: string } {
  if (yaml === undefined) return { error: 'no frontmatter' }
  let raw: unknown
  try {
    raw = YAML.parse(yaml)
  } catch (error) {
    return { error: `invalid YAML: ${String(error)}` }
  }
  const parsed = frontmatterSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map(
        issue => `${issue.path.join('.') || 'frontmatter'}: ${issue.message}`,
      )
      .join('; ')
    return {
      error: `needs a string name and a non-empty description (${issues})`,
    }
  }
  if (parsed.data.name !== dir) {
    return { error: `name "${parsed.data.name}" differs from folder "${dir}"` }
  }
  return { data: parsed.data }
}

function allowedToolsOf(data: Frontmatter): string[] {
  const value = data['allowed-tools']
  if (value === undefined) return []
  const list = typeof value === 'string' ? value.split(/[\s,]+/) : value
  return list.filter(tool => tool !== '')
}

function isTable(token: Token): token is Tokens.Table {
  return token.type === 'table'
}

function isHeading(token: Token): token is Tokens.Heading {
  return token.type === 'heading'
}

function isList(token: Token): token is Tokens.List {
  return token.type === 'list'
}

function cellText(cell: Tokens.TableCell | undefined): string {
  return (cell?.text ?? '').trim()
}

export function readRouterTable(
  body: string,
): { rows: RouterRow[] } | { error: string } {
  const tables = Lexer.lex(body).filter(isTable)
  const [table] = tables
  if (tables.length !== 1 || table === undefined) {
    return { error: `has ${String(tables.length)} tables; expected one` }
  }
  const header = table.header.map(cellText)
  if (header.join(' | ') !== ROUTER_HEADER.join(' | ')) {
    return {
      error: `table header is "${header.join(' | ')}"; expected "${ROUTER_HEADER.join(' | ')}"`,
    }
  }
  const rows = table.rows.map(row => ({
    subject: cellText(row[0]).replace(/^`(.*)`$/, '$1'),
    sources: cellText(row[2])
      .split(',')
      .map(source => source.trim())
      .filter(source => source !== ''),
  }))
  const seen = new Set<string>()
  for (const { subject, sources } of rows) {
    if (seen.has(subject))
      return { error: `subject "${subject}" is listed twice` }
    if (sources.length === 0)
      return { error: `row "${subject}" has no sources` }
    seen.add(subject)
  }
  return { rows }
}

function sectionHeadings(tokens: Token[]): string[] {
  return tokens
    .filter(isHeading)
    .filter(token => token.depth === 2)
    .map(token => token.text.trim())
}

function trustedSources(tokens: Token[]): string[] | undefined {
  const start = tokens.findIndex(
    token =>
      isHeading(token) && token.depth === 2 && token.text === 'Trusted sources',
  )
  if (start === -1) return undefined
  const sources: string[] = []
  for (const token of tokens.slice(start + 1)) {
    if (isHeading(token) && token.depth <= 2) break
    if (isList(token))
      sources.push(...token.items.map(item => item.text.trim()))
  }
  return sources
}

function sameSources(actual: readonly string[], expected: readonly string[]) {
  const left = new Set(actual)
  const right = new Set(expected)
  return (
    left.size === actual.length &&
    left.size === right.size &&
    [...left].every(item => right.has(item))
  )
}

type Report = (rule: RuleId, file: string, message: string) => void

function checkManifests(tree: AgentTree, report: Report) {
  const marketplace = checkMarketplace(tree.files.get(MARKETPLACE))
  if (marketplace !== undefined) report('manifest', MARKETPLACE, marketplace)
  const plugin = checkPlugin(tree.files.get(PLUGIN))
  if (plugin !== undefined) report('manifest', PLUGIN, plugin)
  const mcp = checkMcp(tree.files.get(MCP))
  if (mcp !== undefined) report('allowed-tools', MCP, mcp)
}

function checkSkillFiles(
  tree: AgentTree,
  tools: readonly string[],
  report: Report,
): Map<string, string> {
  const allowed = new Set(['Skill', ...tools.map(t => `mcp__poe2__${t}`)])
  const bodies = new Map<string, string>()
  for (const dir of tree.skillDirs) {
    const file = skillFile(dir)
    const text = tree.files.get(file)
    if (text === undefined) {
      report('skill-file', file, `agent/skills/${dir} has no SKILL.md`)
      continue
    }
    const { yaml, body } = splitFrontmatter(text)
    bodies.set(dir, body)
    const frontmatter = parseFrontmatter(yaml, dir)
    if ('error' in frontmatter) {
      report('frontmatter', file, frontmatter.error)
      continue
    }
    for (const tool of allowedToolsOf(frontmatter.data)) {
      if (!allowed.has(tool)) {
        report(
          'allowed-tools',
          file,
          `"${tool}" is not Skill or a registered poe2 tool`,
        )
      }
    }
  }
  return bodies
}

function checkRouter(
  tree: AgentTree,
  bodies: Map<string, string>,
  report: Report,
): Map<string, string[]> | undefined {
  const file = skillFile(ROUTER)
  const body = bodies.get(ROUTER)
  if (body === undefined) {
    if (!tree.skillDirs.includes(ROUTER)) {
      report('router-table', file, 'there is no router skill')
    }
    return undefined
  }
  const table = readRouterTable(body)
  if ('error' in table) {
    report('router-table', file, table.error)
    return undefined
  }
  const rows = new Map(table.rows.map(row => [row.subject, row.sources]))
  for (const dir of bodies.keys()) {
    if (dir !== ROUTER && !rows.has(dir)) {
      report('router-table', file, `no row for skill folder "${dir}"`)
    }
  }
  for (const subject of rows.keys()) {
    if (subject === ROUTER || !tree.skillDirs.includes(subject)) {
      report('router-table', file, `row "${subject}" has no skill folder`)
    }
  }
  return rows
}

function checkSpecialist(
  dir: string,
  body: string,
  expected: string[] | undefined,
  report: Report,
) {
  const file = skillFile(dir)
  const tokens = Lexer.lex(body)
  const headings = sectionHeadings(tokens)
  for (const section of SECTIONS) {
    const count = headings.filter(heading => heading === section).length
    if (count !== 1) {
      report(
        'sections',
        file,
        `has ${String(count)} "## ${section}" sections; expected one`,
      )
    }
  }

  const actual = trustedSources(tokens)
  if (
    expected !== undefined &&
    actual !== undefined &&
    !sameSources(actual, expected)
  ) {
    report(
      'trusted-sources',
      file,
      `lists [${actual.join(', ')}]; the router row says [${expected.join(', ')}]`,
    )
  }
}

export function checkAgent(
  tree: AgentTree,
  tools: readonly string[],
): Problem[] {
  const problems: Problem[] = []
  const report: Report = (rule, file, message) =>
    problems.push({ rule, file, message })

  checkManifests(tree, report)
  const bodies = checkSkillFiles(tree, tools, report)
  const rows = checkRouter(tree, bodies, report)
  for (const [dir, body] of bodies) {
    if (dir !== ROUTER) checkSpecialist(dir, body, rows?.get(dir), report)
  }

  return problems.sort(
    (a, b) => compare(a.file, b.file) || compare(a.rule, b.rule),
  )
}

function compare(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

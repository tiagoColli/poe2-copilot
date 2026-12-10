import { Lexer, type Token, type Tokens } from 'marked'

export const ROUTER_HEADER = ['Subject', 'Covers', 'Sources it will use']

export type RouterRow = {
  subject: string
  covers: string
  sources: string[]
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

function isTable(token: Token): token is Tokens.Table {
  return token.type === 'table'
}

function cellText(cell: Tokens.TableCell | undefined): string {
  return (cell?.text ?? '').trim()
}

/** The router's table: each subject with what it covers and the sources it will use. */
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
    covers: cellText(row[1]),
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

const PARENTHETICAL = /\s*\(`mcp__poe2__[A-Za-z0-9_-]+`\)/g
const QUALIFIED = /mcp__poe2__([A-Za-z0-9_-]+)/g
const ON_SERVER = /`([A-Za-z0-9_-]+)`\s+on the\s+`poe2`\s+server/g

/** A skill body for the chat: `mcp__poe2__x` is shown as `x`, and a parenthetical naming it again is dropped. */
export function mapToolNames(text: string): string {
  return text.replace(PARENTHETICAL, '').replace(QUALIFIED, '$1')
}

/** The registry tool names a skill body mentions, once each, in order of appearance. */
export function skillToolNames(body: string): string[] {
  const found: { name: string; at: number }[] = []
  for (const match of body.matchAll(QUALIFIED)) {
    if (match[1] !== undefined) found.push({ name: match[1], at: match.index })
  }
  for (const match of body.matchAll(ON_SERVER)) {
    if (match[1] !== undefined) found.push({ name: match[1], at: match.index })
  }
  found.sort((a, b) => a.at - b.at)
  return [...new Set(found.map(({ name }) => name))]
}

/** Said in the system prompt and after every loaded skill: the cards show each source and its time, so the model does not. */
export const CHAT_FRESHNESS_LINE =
  'In this chat, cards next to your answer show each source and when it was fetched. Do not print sources, fetch times or "checked at" lines yourself; this replaces any Freshness instruction in a specialist.'

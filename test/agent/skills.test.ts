import { resolve } from 'node:path'
import { registry } from '@poe2/tools'
import { describe, expect, it } from 'vitest'
import {
  type AgentTree,
  checkAgent,
  loadAgent,
  MARKETPLACE,
  MCP,
  PLUGIN,
  readRouterTable,
  ROUTER,
  SECTIONS,
  skillFile,
  skillToolNames,
  splitFrontmatter,
} from './check-skills.ts'

const repoRoot = resolve(import.meta.dirname, '../..')
const real = loadAgent(repoRoot)
const names = (surface: 'mcp' | 'chat') =>
  registry.offeredIn(surface).map(tool => tool.name)
const tools = names('mcp')
const chatTools = names('chat')
const SPECIALISTS = ['build-coach', 'economy', 'kb-update', 'price-check']
const ROUTER_FILE = skillFile(ROUTER)

function problemsOf(tree: AgentTree) {
  return checkAgent(tree, tools, chatTools).map(({ rule, file }) => ({
    rule,
    file,
  }))
}

function fileOf(tree: AgentTree, path: string): string {
  const text = tree.files.get(path)
  if (text === undefined) throw new Error(`${path} is missing`)
  return text
}

function withFile(
  path: string,
  change: (text: string) => string,
  tree: AgentTree = real,
): AgentTree {
  const files = new Map(tree.files)
  files.set(path, change(fileOf(tree, path)))
  return { files, skillDirs: [...tree.skillDirs] }
}

function withJson(
  path: string,
  change: (json: Record<string, unknown>) => void,
): AgentTree {
  return withFile(path, text => {
    const json = JSON.parse(text) as Record<string, unknown>
    change(json)
    return JSON.stringify(json)
  })
}

function firstPlugin(json: Record<string, unknown>): Record<string, unknown> {
  const [plugin] = json.plugins as Record<string, unknown>[]
  if (plugin === undefined) throw new Error('no plugin')
  return plugin
}

function replaceOnce(text: string, from: string | RegExp, to: string): string {
  const pattern =
    typeof from === 'string'
      ? new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gm')
      : new RegExp(from.source, `${from.flags.replace(/[gm]/g, '')}gm`)
  const count = [...text.matchAll(pattern)].length
  if (count !== 1)
    throw new Error(
      `expected one match of ${String(from)}, got ${String(count)}`,
    )
  return text.replace(pattern, to)
}

function mapLines(text: string, change: (lines: string[]) => string[]): string {
  return change(text.split('\n')).join('\n')
}

function rowIndex(lines: string[], subject: string): number {
  const index = lines.findIndex(line =>
    new RegExp(`^\\|\\s*${subject}\\s*\\|`).test(line),
  )
  if (index === -1) throw new Error(`no router row for ${subject}`)
  return index
}

function dropSection(text: string, section: string): string {
  return mapLines(text, lines => {
    const start = lines.indexOf(`## ${section}`)
    if (start === -1) throw new Error(`no ## ${section}`)
    const next = lines.findIndex(
      (line, i) => i > start && line.startsWith('## '),
    )
    return [...lines.slice(0, start), ...(next === -1 ? [] : lines.slice(next))]
  })
}

function sourceBullets(lines: string[]): number[] {
  const start = lines.indexOf('## Trusted sources')
  if (start === -1) throw new Error('no ## Trusted sources')
  const indexes: number[] = []
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.startsWith('#')) break
    if (line.startsWith('- ')) indexes.push(i)
  }
  if (indexes.length === 0) throw new Error('no source bullets')
  return indexes
}

function setAllowedTools(value: string | undefined) {
  return (text: string) =>
    replaceOnce(
      text,
      /^allowed-tools: .*\n/,
      value === undefined ? '' : `allowed-tools: ${value}\n`,
    )
}

function withoutFile(path: string, tree: AgentTree = real): AgentTree {
  const files = new Map(tree.files)
  if (!files.delete(path)) throw new Error(`${path} is missing`)
  return { files, skillDirs: [...tree.skillDirs] }
}

function editBullets(change: (bullets: number[], lines: string[]) => string[]) {
  return (text: string) =>
    mapLines(text, lines => change(sourceBullets(lines), lines))
}

const ECONOMY = skillFile('economy')

describe('the real agent folder', () => {
  it('the real agent folder passes every rule', () => {
    expect(real.skillDirs.filter(dir => dir !== ROUTER)).toEqual(SPECIALISTS)
    expect(tools).toContain('ping')
    expect(checkAgent(real, tools, chatTools)).toEqual([])
  })

  it('kb-update adds guide links through import_guide_links and never fetches the site', () => {
    const { yaml, body } = splitFrontmatter(
      fileOf(real, skillFile('kb-update')),
    )
    expect(yaml).toMatch(/^allowed-tools: .*mcp__poe2__import_guide_links/m)
    const step = body
      .split('\n')
      .find(line => /^\d+\. .*`import_guide_links`/.test(line))
    expect(step).toContain("Never open or fetch the guide's site")
    expect(step).toContain('already reviewed')
  })

  it('the router table gives each subject its confirmed sources', () => {
    const { body } = splitFrontmatter(fileOf(real, ROUTER_FILE))
    expect(readRouterTable(body)).toEqual({
      rows: [
        {
          subject: 'economy',
          covers:
            'currency exchange rates, market trends, value of a currency or bulk item',
          sources: ['poe2scout (live)', 'trade site exchange'],
        },
        {
          subject: 'price-check',
          covers: 'one specific item pasted or described, with mods',
          sources: ['trade site search', 'our price-check history'],
        },
        {
          subject: 'build-coach',
          covers: 'a character, passives, skills, gear, PoB code',
          sources: ['PoB code', 'patch notes', 'KB'],
        },
        {
          subject: 'kb-update',
          covers: 'add or correct a fact in our KB',
          sources: ['KB'],
        },
      ],
    })
  })

  it('passes with CRLF line endings', () => {
    let tree = real
    for (const path of tree.files.keys()) {
      tree = withFile(path, text => text.replaceAll('\n', '\r\n'), tree)
    }
    expect(problemsOf(tree)).toEqual([])
  })

  it('reports missing files instead of throwing', () => {
    const empty = loadAgent(resolve(repoRoot, 'no-such-folder'))
    expect(empty).toEqual({ files: new Map(), skillDirs: [] })
    expect(problemsOf(empty)).toEqual([
      { rule: 'manifest', file: MARKETPLACE },
      { rule: 'allowed-tools', file: MCP },
      { rule: 'manifest', file: PLUGIN },
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })
})

describe('manifest', () => {
  it('manifest: flags a plugin not named poe2', () => {
    const tree = withJson(MARKETPLACE, json => {
      firstPlugin(json).name = 'poe2x'
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: MARKETPLACE }])
  })

  it('flags a plugin source other than ./agent', () => {
    const tree = withJson(MARKETPLACE, json => {
      firstPlugin(json).source = './agents'
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: MARKETPLACE }])
  })

  it('flags a plugin.json not named poe2', () => {
    const tree = withJson(PLUGIN, json => {
      json.name = 'copilot'
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: PLUGIN }])
  })

  it('flags a second plugin in the marketplace', () => {
    const tree = withJson(MARKETPLACE, json => {
      ;(json.plugins as unknown[]).push({ name: 'other', source: './other' })
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: MARKETPLACE }])
  })

  it('flags a marketplace not named poe2-copilot', () => {
    const tree = withJson(MARKETPLACE, json => {
      json.name = 'poe2'
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: MARKETPLACE }])
  })

  it('flags a marketplace with no plugins', () => {
    const tree = withJson(MARKETPLACE, json => {
      json.plugins = []
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: MARKETPLACE }])
  })

  it('flags a plugin.json that is not valid JSON', () => {
    const tree = withFile(PLUGIN, text => text.slice(0, -3))
    expect(problemsOf(tree)).toEqual([{ rule: 'manifest', file: PLUGIN }])
  })

  it('flags a missing marketplace without throwing', () => {
    const files = new Map(real.files)
    files.delete(MARKETPLACE)
    expect(problemsOf({ files, skillDirs: real.skillDirs })).toEqual([
      { rule: 'manifest', file: MARKETPLACE },
    ])
  })
})

describe('skill-file', () => {
  it('skill-file: flags a folder with no SKILL.md', () => {
    const tree = { files: real.files, skillDirs: [...real.skillDirs, 'extra'] }
    expect(problemsOf(tree)).toEqual([
      { rule: 'skill-file', file: skillFile('extra') },
    ])
  })
})

describe('skill-file, no cascade', () => {
  it('flags only skill-file when a specialist with a router row loses its SKILL.md', () => {
    expect(problemsOf(withoutFile(ECONOMY))).toEqual([
      { rule: 'skill-file', file: ECONOMY },
    ])
  })

  it('flags only skill-file when the router folder has no SKILL.md', () => {
    expect(problemsOf(withoutFile(ROUTER_FILE))).toEqual([
      { rule: 'skill-file', file: ROUTER_FILE },
    ])
  })

  it('flags only router-table when there is no router folder', () => {
    const tree = withoutFile(ROUTER_FILE)
    tree.skillDirs = tree.skillDirs.filter(dir => dir !== ROUTER)
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })
})

describe('frontmatter', () => {
  it('accepts a byte order mark', () => {
    expect(problemsOf(withFile(ECONOMY, text => `\uFEFF${text}`))).toEqual([])
  })

  it('reads frontmatter that ends the file without a newline', () => {
    expect(splitFrontmatter('---\nname: x\n---')).toEqual({
      yaml: 'name: x',
      body: '',
    })
  })

  it.each([
    ['missing', ''],
    ['whitespace only', 'description: "   "\n'],
  ])('flags a description that is %s, in one line', (_label, line) => {
    const tree = withFile(ECONOMY, text =>
      replaceOnce(text, /^description: .*\n/, line),
    )
    const problems = checkAgent(tree, tools, chatTools)
    expect(problems.map(({ rule, file }) => ({ rule, file }))).toEqual([
      { rule: 'frontmatter', file: ECONOMY },
    ])
    expect(problems[0]?.message).not.toContain('\n')
  })

  it('flags a SKILL.md with no frontmatter', () => {
    const tree = withFile(ECONOMY, text =>
      replaceOnce(text, /^---\n[\s\S]*?\n---\n/, ''),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'frontmatter', file: ECONOMY }])
  })

  it('flags invalid YAML without throwing', () => {
    const tree = withFile(ECONOMY, text =>
      replaceOnce(text, 'name: economy', 'name: ['),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'frontmatter', file: ECONOMY }])
  })

  it('frontmatter: flags a name that differs from its folder', () => {
    const file = skillFile('price-check')
    const tree = withFile(file, text =>
      replaceOnce(text, 'name: price-check', 'name: economy'),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'frontmatter', file }])
  })

  it('flags an empty description', () => {
    const tree = withFile(ECONOMY, text =>
      replaceOnce(text, /^description: .*$/, 'description: ""'),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'frontmatter', file: ECONOMY }])
  })
})

describe('tool-names', () => {
  const addToTools = (suffix: string) => (text: string) =>
    replaceOnce(text, /^(`ping` on the .*)$/m, `$1 ${suffix}`)

  it('tool-names: flags a skill body that names a tool that is not in the registry', () => {
    const tree = withFile(ECONOMY, addToTools('Also mcp__poe2__nope.'))
    expect(problemsOf(tree)).toEqual([{ rule: 'tool-names', file: ECONOMY }])
  })

  it('tool-names: flags a Tools line for a tool that is not registered', () => {
    const tree = withFile(
      ECONOMY,
      addToTools('And `nope` on the `poe2` server.'),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'tool-names', file: ECONOMY }])
  })

  it('tool-names: flags a loadable skill that names an MCP-only tool', () => {
    const tree = withFile(ECONOMY, addToTools('Also mcp__poe2__run_job.'))
    expect(problemsOf(tree)).toEqual([{ rule: 'tool-names', file: ECONOMY }])
  })

  it('tool-names: flags a loadable skill that names a chat-only tool', () => {
    const tree = withFile(ECONOMY, addToTools('Also mcp__poe2__load_skill.'))
    expect(problemsOf(tree)).toEqual([{ rule: 'tool-names', file: ECONOMY }])
  })

  it('tool-names: accepts kb-update naming an MCP-only tool', () => {
    const body = splitFrontmatter(fileOf(real, skillFile('kb-update'))).body
    expect(skillToolNames(body)).toContain('import_guide_links')
    expect(chatTools).not.toContain('import_guide_links')
    expect(tools).toContain('import_guide_links')
    expect(problemsOf(real)).toEqual([])
  })

  it('tool-names: accepts every tool the real skills name', () => {
    const named = SPECIALISTS.flatMap(dir =>
      skillToolNames(splitFrontmatter(fileOf(real, skillFile(dir))).body),
    )
    expect(named.length).toBeGreaterThan(0)
    expect(
      checkAgent(real, tools, chatTools).filter(p => p.rule === 'tool-names'),
    ).toEqual([])
  })
})

describe('allowed-tools', () => {
  it.each(['Read', 'mcp__poe2__pign', 'mcp__other__ping'])(
    'allowed-tools: flags a tool outside Skill and the registered poe2 tools (%s)',
    tool => {
      const tree = withFile(ECONOMY, setAllowedTools(tool))
      expect(problemsOf(tree)).toEqual([
        { rule: 'allowed-tools', file: ECONOMY },
      ])
    },
  )

  it('flags a bad entry in a YAML list', () => {
    const tree = withFile(ECONOMY, setAllowedTools('[Skill, Read]'))
    expect(problemsOf(tree)).toEqual([{ rule: 'allowed-tools', file: ECONOMY }])
  })

  it.each([
    ['a space-separated string', '"Skill mcp__poe2__ping"'],
    ['a comma-separated string', 'Skill, mcp__poe2__ping'],
    ['a YAML list', '[Skill, mcp__poe2__ping]'],
    ['no key', undefined],
  ])('accepts %s', (_label, value) => {
    expect(problemsOf(withFile(ECONOMY, setAllowedTools(value)))).toEqual([])
  })

  it('flags an .mcp.json with no poe2 server, once', () => {
    const tree = withJson(MCP, json => {
      const servers = json.mcpServers as Record<string, unknown>
      json.mcpServers = { poe: servers.poe2 }
    })
    expect(problemsOf(tree)).toEqual([{ rule: 'allowed-tools', file: MCP }])
  })
})

describe('router-table', () => {
  it('router-table: flags a skill folder with no router row', () => {
    const tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines =>
        lines.filter((_, i) => i !== rowIndex(lines, 'kb-update')),
      ),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('flags a row with no skill folder', () => {
    const tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines => {
        const at = rowIndex(lines, 'kb-update') + 1
        return [
          ...lines.slice(0, at),
          '| trade | trading | KB |',
          ...lines.slice(at),
        ]
      }),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('flags a duplicated subject', () => {
    const tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines => {
        const at = rowIndex(lines, 'economy')
        return [
          ...lines.slice(0, at + 1),
          lines[at] ?? '',
          ...lines.slice(at + 1),
        ]
      }),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('flags a wrong header', () => {
    const tree = withFile(ROUTER_FILE, text =>
      replaceOnce(text, 'Sources it will use', 'Sources'),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('accepts a subject in backticks', () => {
    const tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines => {
        const at = rowIndex(lines, 'economy')
        const edited = (lines[at] ?? '').replace('economy', '`economy`')
        if (!edited.includes('`economy`')) throw new Error('row not edited')
        return lines.map((line, i) => (i === at ? edited : line))
      }),
    )
    expect(problemsOf(tree)).toEqual([])
  })

  it('flags a router with two tables', () => {
    const tree = withFile(
      ROUTER_FILE,
      text => `${text}\n| a | b |\n| - | - |\n| c | d |\n`,
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('flags a row with no sources, even when the skill lists none', () => {
    let tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines => {
        const at = rowIndex(lines, 'kb-update')
        return lines.map((line, i) =>
          i === at ? '| kb-update | add or correct a fact in our KB | |' : line,
        )
      }),
    )
    tree = withFile(
      skillFile('kb-update'),
      editBullets((bullets, lines) =>
        lines.filter((_, i) => !bullets.includes(i)),
      ),
      tree,
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })

  it('flags a router with no table', () => {
    const tree = withFile(ROUTER_FILE, text =>
      mapLines(text, lines => lines.filter(line => !line.startsWith('|'))),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'router-table', file: ROUTER_FILE },
    ])
  })
})

describe('sections', () => {
  const cases = SPECIALISTS.flatMap(dir =>
    SECTIONS.map(section => [section, dir] as const),
  )

  it.each(cases)(
    'sections: flags a missing %s section in %s',
    (section, dir) => {
      const file = skillFile(dir)
      const tree = withFile(file, text => dropSection(text, section))
      expect(problemsOf(tree)).toEqual([{ rule: 'sections', file }])
    },
  )

  it('flags a duplicated section', () => {
    const tree = withFile(ECONOMY, text => `${text}\n## Freshness\n\nAgain.\n`)
    expect(problemsOf(tree)).toEqual([{ rule: 'sections', file: ECONOMY }])
  })

  it('ignores a heading inside a code fence', () => {
    const tree = withFile(
      ECONOMY,
      text => `${text}\n\`\`\`\n## Freshness\n\`\`\`\n`,
    )
    expect(problemsOf(tree)).toEqual([])
  })

  it('flags a section at the wrong heading depth', () => {
    const tree = withFile(ECONOMY, text =>
      replaceOnce(text, /^## Freshness$/, '### Freshness'),
    )
    expect(problemsOf(tree)).toEqual([{ rule: 'sections', file: ECONOMY }])
  })
})

describe('trusted-sources', () => {
  it.each(SPECIALISTS)(
    'trusted-sources: flags %s when its sources differ from the router row',
    dir => {
      const file = skillFile(dir)
      const tree = withFile(file, text =>
        mapLines(text, lines => {
          const [first] = sourceBullets(lines)
          return lines.filter((_, i) => i !== first)
        }),
      )
      expect(problemsOf(tree)).toEqual([{ rule: 'trusted-sources', file }])
    },
  )

  it.each(SPECIALISTS)(
    'trusted-sources: flags %s when a source is renamed',
    dir => {
      const file = skillFile(dir)
      const tree = withFile(
        file,
        editBullets(([first], lines) =>
          lines.map((line, i) => (i === first ? '- renamed source' : line)),
        ),
      )
      expect(problemsOf(tree)).toEqual([{ rule: 'trusted-sources', file }])
    },
  )

  it.each([
    ['an extra source', '- extra source'],
    ['a duplicated source', '- poe2scout (live)'],
  ])('flags %s', (_label, bullet) => {
    const tree = withFile(
      ECONOMY,
      editBullets(([first], lines) =>
        lines.flatMap((line, i) => (i === first ? [line, bullet] : [line])),
      ),
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'trusted-sources', file: ECONOMY },
    ])
  })

  it('accepts the sources in another order', () => {
    const tree = withFile(ECONOMY, text =>
      mapLines(text, lines => {
        const [a, b] = sourceBullets(lines)
        if (a === undefined || b === undefined)
          throw new Error('needs two bullets')
        return lines.map((line, i) =>
          i === a ? (lines[b] ?? '') : i === b ? (lines[a] ?? '') : line,
        )
      }),
    )
    expect(problemsOf(tree)).toEqual([])
  })
})

describe('several problems', () => {
  it('reports one problem per edited file, sorted by file', () => {
    let tree = withFile(skillFile('price-check'), text =>
      replaceOnce(text, 'name: price-check', 'name: economy'),
    )
    tree = withFile(ECONOMY, setAllowedTools('Read'), tree)
    tree = withFile(
      skillFile('kb-update'),
      text =>
        mapLines(text, lines => {
          const [first] = sourceBullets(lines)
          return lines.filter((_, i) => i !== first)
        }),
      tree,
    )
    expect(problemsOf(tree)).toEqual([
      { rule: 'allowed-tools', file: ECONOMY },
      { rule: 'trusted-sources', file: skillFile('kb-update') },
      { rule: 'frontmatter', file: skillFile('price-check') },
    ])
  })
})

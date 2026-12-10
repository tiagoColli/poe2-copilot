import { describe, expect, test } from 'vitest'
import {
  mapToolNames,
  readRouterTable,
  skillToolNames,
  splitFrontmatter,
} from './skills.ts'

const TABLE = `
| Subject | Covers | Sources it will use |
| --- | --- | --- |
| economy | currency rates, trends | poe2scout (live), trade site exchange |
| \`kb-update\` | add a fact | KB |
`

describe('readRouterTable', () => {
  test('readRouterTable returns each subject with its Covers text and its sources', () => {
    expect(readRouterTable(TABLE)).toEqual({
      rows: [
        {
          subject: 'economy',
          covers: 'currency rates, trends',
          sources: ['poe2scout (live)', 'trade site exchange'],
        },
        { subject: 'kb-update', covers: 'add a fact', sources: ['KB'] },
      ],
    })
  })

  test('readRouterTable refuses a table with another header', () => {
    const result = readRouterTable(
      '| Subject | Sources it will use | Covers |\n| --- | --- | --- |\n| a | b | c |',
    )
    expect(result).toMatchObject({
      error: expect.stringContaining('header') as string,
    })
  })
})

describe('splitFrontmatter', () => {
  test('splits the frontmatter from the body and normalises CRLF', () => {
    expect(splitFrontmatter('---\r\nname: x\r\n---\r\nbody\r\n')).toEqual({
      yaml: 'name: x',
      body: 'body\n',
    })
    expect(splitFrontmatter('no frontmatter\n')).toEqual({
      yaml: undefined,
      body: 'no frontmatter\n',
    })
  })
})

describe('mapToolNames', () => {
  test.each([
    [
      '`ping` on the `poe2` server (`mcp__poe2__ping`), until real tools exist.',
      '`ping` on the `poe2` server, until real tools exist.',
    ],
    [
      '- `import_guide_links` on the `poe2` server (`mcp__poe2__import_guide_links`): stores guide links',
      '- `import_guide_links` on the `poe2` server: stores guide links',
    ],
    ['Call `mcp__poe2__ping`.', 'Call `ping`.'],
    ['`mcp__other__x` and `mcp__poe2__`', '`mcp__other__x` and `mcp__poe2__`'],
    [
      'Call mcp__poe2__a, then mcp__poe2__b-c.\r\nNext line',
      'Call a, then b-c.\r\nNext line',
    ],
  ])(
    'mapToolNames turns mcp__poe2__x into x and drops the parenthetical (%#)',
    (input, expected) => {
      expect(mapToolNames(input)).toBe(expected)
    },
  )
})

describe('skillToolNames', () => {
  test.each([
    ['Call mcp__poe2__ping.', ['ping']],
    [
      '- `import_guide_links` on the `poe2` server (`mcp__poe2__import_guide_links`): x',
      ['import_guide_links'],
    ],
    ['the `poe2` server answers', []],
    ['use mcp__poe2__a-b now', ['a-b']],
    ['`b` on the `poe2` server, then mcp__poe2__a', ['b', 'a']],
  ])(
    'skillToolNames finds mcp__poe2__ names and names followed by on the poe2 server (%#)',
    (body, expected) => {
      expect(skillToolNames(body)).toEqual(expected)
    },
  )
})

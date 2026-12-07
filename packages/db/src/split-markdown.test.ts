import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { splitMarkdown } from './split-markdown.ts'

const fence = '```'

describe('splitMarkdown', () => {
  test.each([
    {
      name: 'S1 no headings gives one chunk with an empty path',
      markdown: 'First paragraph.\n\nSecond paragraph.\n',
      expected: [
        { headingPath: '', text: 'First paragraph.\n\nSecond paragraph.' },
      ],
    },
    {
      name: 'S2 text before the first heading has an empty path',
      markdown: 'Intro.\n\n# A\n\nAbout A.\n',
      expected: [
        { headingPath: '', text: 'Intro.' },
        { headingPath: 'A', text: 'About A.' },
      ],
    },
    {
      name: 'S3 nested headings build the path',
      markdown: '# A\n\na\n\n## B\n\nb\n\n### C\n\nc\n',
      expected: [
        { headingPath: 'A', text: 'a' },
        { headingPath: 'A > B', text: 'b' },
        { headingPath: 'A > B > C', text: 'c' },
      ],
    },
    {
      name: 'S4 a skipped level nests under the last heading, and a sibling replaces it',
      markdown: '# A\n\na\n\n### C\n\nc\n\n## B\n\nb\n',
      expected: [
        { headingPath: 'A', text: 'a' },
        { headingPath: 'A > C', text: 'c' },
        { headingPath: 'A > B', text: 'b' },
      ],
    },
    {
      name: 'S5 inline formatting is dropped from the path',
      markdown: '## **Ice Nova** changes\n\nMore damage.\n',
      expected: [{ headingPath: 'Ice Nova changes', text: 'More damage.' }],
    },
    {
      name: 'S6 a heading inside a code fence is text',
      markdown: `## B\n\n${fence}\n# not a heading\n${fence}\n`,
      expected: [
        { headingPath: 'B', text: `${fence}\n# not a heading\n${fence}` },
      ],
    },
    {
      name: 'S7 a setext heading is a heading',
      markdown: 'Title\n=====\n\nBody.\n',
      expected: [{ headingPath: 'Title', text: 'Body.' }],
    },
    {
      name: 'S8 an empty section is dropped',
      markdown: '## Empty\n## Next\n\nText.\n',
      expected: [{ headingPath: 'Next', text: 'Text.' }],
    },
    {
      name: 'S9 a bold-only line is not a heading',
      markdown: '**Bold only line**\n\nText.\n',
      expected: [{ headingPath: '', text: '**Bold only line**\n\nText.' }],
    },
    {
      name: 'S10 an empty document gives no chunk',
      markdown: '',
      expected: [],
    },
    {
      name: 'S11 sibling headings with the same title stay in input order',
      markdown:
        '## Changes\n\none\n\n## Changes\n\ntwo\n\n## Changes\n\nthree\n',
      expected: [
        { headingPath: 'Changes', text: 'one' },
        { headingPath: 'Changes', text: 'two' },
        { headingPath: 'Changes', text: 'three' },
      ],
    },
    {
      name: 'S12 a new top heading resets the path',
      markdown: '# A\n\na\n\n## B\n\nb\n\n# C\n\nc\n\n## D\n\nd\n',
      expected: [
        { headingPath: 'A', text: 'a' },
        { headingPath: 'A > B', text: 'b' },
        { headingPath: 'C', text: 'c' },
        { headingPath: 'C > D', text: 'd' },
      ],
    },
  ])('$name', ({ markdown, expected }) => {
    expect(splitMarkdown(markdown)).toEqual(expected)
  })

  test('a section keeps its lists and paragraphs as written', () => {
    const markdown =
      '## Flasks\n\n- Life flasks recover more.\n- Mana flasks recover less.\n\nNote.\n'
    expect(splitMarkdown(markdown)).toEqual([
      {
        headingPath: 'Flasks',
        text: '- Life flasks recover more.\n- Mana flasks recover less.\n\nNote.',
      },
    ])
  })
})

describe('package', () => {
  test('the db package lists marked in dependencies', () => {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['marked']).toBeDefined()
  })
})

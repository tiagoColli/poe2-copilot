import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { htmlToMarkdown } from './html.ts'

function fixture(name: string): string {
  return readFileSync(
    join(import.meta.dirname, 'fixtures', 'html', name),
    'utf8',
  )
}

function headings(markdown: string): string[] {
  return markdown.split('\n').filter(line => /^#{1,6} /.test(line))
}

describe('htmlToMarkdown', () => {
  test('H1: an <h3> title then a list', () => {
    expect(
      htmlToMarkdown(
        '<h3>0.5.5h Patch Notes</h3><br/><ul><li>Fixed a bug.</li></ul>',
      ),
    ).toBe('### 0.5.5h Patch Notes\n\n- Fixed a bug.')
  })

  test('a bold line between breaks becomes a heading', () => {
    expect(
      htmlToMarkdown(
        'intro<br/><br/><strong>Endgame Changes</strong><br/><br/><ul><li>x</li></ul>',
      ),
    ).toBe('intro\n\n### Endgame Changes\n\n- x')
  })

  test('H3: a bold sentence stays bold text', () => {
    const html =
      '<strong>Unfortunately this patch had issues and had to be rolled back.</strong><br/>'
    expect(htmlToMarkdown(html)).toBe(
      '**Unfortunately this patch had issues and had to be rolled back.**',
    )
  })

  test('H4: a trailing colon is dropped from a bold heading', () => {
    expect(htmlToMarkdown('<strong>Updated Patch Notes:</strong> <br/>')).toBe(
      '### Updated Patch Notes',
    )
  })

  test('H5: a bold line of 81 characters stays bold text', () => {
    const text = 'A'.repeat(81)
    expect(htmlToMarkdown(`<strong>${text}</strong><br/>`)).toBe(`**${text}**`)
    const eighty = 'A'.repeat(80)
    expect(htmlToMarkdown(`<strong>${eighty}</strong><br/>`)).toBe(
      `### ${eighty}`,
    )
  })

  test('H6: bold inside a list item stays bold', () => {
    expect(
      htmlToMarkdown(
        '<ul><li><strong>Ice Nova</strong> now freezes.</li></ul>',
      ),
    ).toBe('- **Ice Nova** now freezes.')
  })

  test('H7: bold inside a sentence stays inline', () => {
    expect(htmlToMarkdown('text <strong>x</strong> text<br/>')).toBe(
      'text **x** text',
    )
  })

  test('H8: a table of contents is removed', () => {
    expect(
      htmlToMarkdown(
        '<h3>Table of Contents</h3><ul><li><a href="#a">A</a></li></ul><h3>A</h3>',
      ),
    ).toBe('### A')
  })

  test('H9: a list with more than anchor links is kept', () => {
    expect(
      htmlToMarkdown('<ul><li><a href="#a">A</a> and more</li></ul>'),
    ).toBe('- and more')
  })

  test('H10: a Return to top link is removed', () => {
    expect(htmlToMarkdown('text<br/><a href="#top">Return to top</a>')).toBe(
      'text',
    )
  })

  test('H11: style and images are removed', () => {
    expect(
      htmlToMarkdown(
        '<style>.x{}</style>before<img src="https://h.test/a.png" alt="a">after',
      ),
    ).toBe('beforeafter')
  })

  test('H12: a spoiler title becomes a heading and the Show button is gone', () => {
    const markdown = htmlToMarkdown(
      '<div class="spoiler"><div class="spoilerTitle"><span>Updates for 4/9/26</span><input type="button" value="Show"></div><div class="spoilerContent"><ul><li>Content.</li></ul></div></div>',
    )
    expect(markdown).toBe('### Updates for 4/9/26\n\n- Content.')
    expect(markdown).not.toContain('Show')
  })

  test('H13: <h2> and <h3> keep their levels', () => {
    expect(
      htmlToMarkdown(
        '<h2>Content Update 0.5.5 — X</h2><h3>Ritual Changes</h3>',
      ),
    ).toBe('## Content Update 0.5.5 — X\n\n### Ritual Changes')
  })

  test('H14: entities are decoded', () => {
    expect(htmlToMarkdown('I&#39;m here')).toBe("I'm here")
  })

  test('H15: an absolute link is kept', () => {
    expect(
      htmlToMarkdown('<a href="https://pathofexile2.com/purchase">Thanks</a>'),
    ).toBe('[Thanks](https://pathofexile2.com/purchase)')
  })

  test('H16: four breaks leave at most one blank line', () => {
    expect(htmlToMarkdown('a<br/><br/><br/><br/>b')).toBe('a\n\nb')
  })

  test('a single break is a new line, two are a paragraph', () => {
    expect(htmlToMarkdown('a<br/>b<br/>\n<br/>\nc')).toBe('a\nb\n\nc')
  })

  test('H17: a bold line with nothing before it is a heading', () => {
    expect(
      htmlToMarkdown('<div><strong>Bold first</strong><br/>text</div>'),
    ).toBe('### Bold first\n\ntext')
  })

  test('H18: <b> works like <strong>', () => {
    expect(htmlToMarkdown('x<br/><b>Player Changes</b><br/>')).toBe(
      'x\n\n### Player Changes',
    )
  })

  test('H19: an empty body is empty', () => {
    expect(htmlToMarkdown('')).toBe('')
    expect(htmlToMarkdown('  \n ')).toBe('')
  })

  test('H20: a bold question stays bold', () => {
    expect(htmlToMarkdown('<strong>Why?</strong><br/>')).toBe('**Why?**')
  })

  test('an ordered list keeps its numbers', () => {
    expect(htmlToMarkdown('<ol start="3"><li>one</li><li>two</li></ol>')).toBe(
      '3. one\n4. two',
    )
  })

  test('no line ends in spaces', () => {
    const markdown = htmlToMarkdown(fixture('strong-line-note.html'))
    expect(
      markdown.split('\n').filter(line => line !== line.trimEnd()),
    ).toEqual([])
    expect(markdown).not.toMatch(/\n{3,}/)
  })
})

describe('htmlToMarkdown on the three GGG shapes', () => {
  test('an <h3> note', () => {
    expect(htmlToMarkdown(fixture('h3-note.html'))).toBe(
      [
        '### 0.5.5h Patch Notes',
        '',
        '- Fixed a synthetic bug where a skill did nothing.',
        '- Fixed a synthetic crash.',
      ].join('\n'),
    )
  })

  test('a note with <strong> section lines', () => {
    const markdown = htmlToMarkdown(fixture('strong-line-note.html'))
    expect(headings(markdown)).toEqual([
      '### 0.5.1 Patch Notes',
      '### Endgame Changes',
      '### Player Changes',
      '### Bug Fixes',
    ])
    expect(markdown).toContain(
      '**This synthetic patch had to be rolled back.**',
    )
    expect(markdown).toContain('- **Synthetic Skill** now does more.')
  })

  test('a major note with style, image, contents, spoiler and Return to top', () => {
    const markdown = htmlToMarkdown(fixture('major-note.html'))
    expect(headings(markdown)).toEqual([
      '## Content Update 0.5.5 — Synthetic Expansion',
      '### Updates for 4/9/26',
      '### Ritual Changes',
      '### Bug Fixes',
    ])
    for (const gone of [
      'Table of Contents',
      'Return to top',
      'Show',
      'synthetic.png',
      'color: red',
      '](#',
    ]) {
      expect(markdown).not.toContain(gone)
    }
  })
})

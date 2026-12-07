import { describe, expect, test } from 'vitest'
import { findRepoeLabel } from '../index.ts'

const indexPage = `<!DOCTYPE html>
<html>
<head>
 <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
 <meta name="Author" content="Made by 'tree'">
 <title>RePoE - PoE2 version 0.5.5.10</title>
</head>
<body>
\t<h1><a href="https://github.com/repoe-fork/repoe-fork">RePoE</a> - PoE2 version 0.5.5.10</h1><p>
</body>
</html>
`

describe('findRepoeLabel', () => {
  test('finds 0.5.5.10 in the real index page', () => {
    expect(findRepoeLabel(indexPage)).toEqual({ ok: true, label: '0.5.5.10' })
  })

  test('the same label in the title and the heading is one label', () => {
    expect(
      findRepoeLabel(
        '<title>RePoE - PoE2 version 0.5.5.10</title><h1>RePoE - PoE2 version 0.5.5.10</h1>',
      ),
    ).toEqual({ ok: true, label: '0.5.5.10' })
  })

  test.each([
    ['a page without PoE2 version', '<title>RePoE</title>'],
    ['PoE2 version followed by a tag', '<title>PoE2 version </title>'],
    ['an empty string', ''],
  ])('%s has no version label', (_name, html) => {
    expect(findRepoeLabel(html)).toEqual({
      ok: false,
      reason: 'no version label',
    })
  })

  test.each([
    ['PoE2 version 0.5.5.10.</title>', '0.5.5.10.'],
    ['PoE2 version 0.5.5.10)</title>', '0.5.5.10)'],
    ['PoE2 version 0.5.5.10&nbsp;x</title>', '0.5.5.10&nbsp;x'],
    ['PoE2 version 1.0-beta</title>', '1.0-beta'],
  ])('%j is refused as an unreadable label', (html, raw) => {
    expect(findRepoeLabel(html)).toEqual({
      ok: false,
      reason: `unreadable version label: ${raw}`,
    })
  })

  test('two different labels are refused', () => {
    expect(
      findRepoeLabel(
        '<title>RePoE - PoE2 version 0.5.5.10</title><h1>PoE2 version 0.5.5.11</h1>',
      ),
    ).toEqual({
      ok: false,
      reason: 'two version labels: 0.5.5.10, 0.5.5.11',
    })
  })

  test.each([
    ['PoE2 version 1.0.0</title>', '1.0.0'],
    ['PoE2 version 1.0</title>', '1.0'],
    ['PoE2 version 0.5.5b</title>', '0.5.5b'],
    ['PoE2 version 0.5.5.10"', '0.5.5.10'],
  ])('reads %j as %s, as written', (html, label) => {
    expect(findRepoeLabel(html)).toEqual({ ok: true, label })
  })
})

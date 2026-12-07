import { describe, expect, test } from 'vitest'
import { parseGameVersion } from '../game-version.ts'
import { parseItemText } from './parse.ts'
import { listFixtures, readExpected, type Fixture } from './test-fixtures.ts'

const fixtures = listFixtures()
const SYNTHETIC = 'synthetic'
const LABEL_PART = ' · '

const AC6_CATEGORIES: readonly (readonly [string, string])[] = [
  ['rare weapon', '0.5.5/rare-bow-unmet.advanced'],
  ['rare armour', '0.5.5/rare-body-armour.advanced'],
  ['rare jewellery', '0.5.5/rare-ring-crafted.advanced'],
  ['unique', '0.5.5/unique-helmet.advanced'],
  ['unique, plain', '0.5.5/unique-mace.plain'],
  ['magic', '0.5.5/charm-no-quality.advanced'],
  ['normal', '0.1/normal-ring.plain'],
  ['unidentified', 'ee2/unidentified-base.either'],
  ['corrupted', '0.5.5/rare-gloves-desecrated-corrupted.advanced'],
  ['stackable currency', '0.5.5/currency-stack.either'],
  ['gem', 'ee2/meta-skill-gem.either'],
  ['cannot use', 'synthetic/cannot-use-rare-item.advanced'],
]

function withCrlfAndTrailingSpaces(text: string): string {
  return text
    .split('\n')
    .map(line => (line === '' ? line : `${line} \t `))
    .join('\r\n')
}

function optionsOf(fixture: Fixture) {
  return readExpected(fixture)?.options ?? {}
}

describe('item text fixtures', () => {
  test('there are fixtures to run', () => {
    expect(fixtures.length).toBeGreaterThan(0)
  })

  test('FX6: every fixture has its expected file', () => {
    const missing = fixtures
      .filter(fixture => readExpected(fixture) === undefined)
      .map(fixture => fixture.expectedPath)
    expect(missing).toEqual([])
  })

  test.each(fixtures.map(fixture => [fixture.name, fixture] as const))(
    'FX1: %s matches its expected result',
    (_name, fixture) => {
      const expected = readExpected(fixture)
      expect(expected, `missing ${fixture.expectedPath}`).toBeDefined()
      expect(parseItemText(fixture.text, optionsOf(fixture))).toEqual(
        expected?.result,
      )
    },
  )

  test.each(fixtures.map(fixture => [fixture.name, fixture] as const))(
    'FX2: %s reads in the format its file name says',
    (_name, fixture) => {
      const result = parseItemText(fixture.text, optionsOf(fixture))
      expect(result.ok && result.item.format).toBe(fixture.format)
    },
  )

  test.each(fixtures.map(fixture => [fixture.name, fixture] as const))(
    'FX3: %s has a game-version label',
    (_name, fixture) => {
      const label = fixture.label ?? ''
      const [first = ''] = label.split(LABEL_PART)
      if (first === SYNTHETIC) return
      expect(() => parseGameVersion(first.replace('≤', ''))).not.toThrow()
    },
  )

  test('FX4: every AC6 category and both copy formats have a fixture', () => {
    const names = new Set(fixtures.map(fixture => fixture.name))
    const missing = AC6_CATEGORIES.filter(([, name]) => !names.has(name))
    expect(missing).toEqual([])
    const formats = new Set(fixtures.map(fixture => fixture.format))
    expect(formats.has('plain')).toBe(true)
    expect(formats.has('advanced')).toBe(true)
  })

  test.each(fixtures.map(fixture => [fixture.name, fixture] as const))(
    'FX5: %s with CRLF and trailing spaces gives its expected result',
    (_name, fixture) => {
      const options = optionsOf(fixture)
      expect(
        parseItemText(withCrlfAndTrailingSpaces(fixture.text), options),
      ).toEqual(parseItemText(fixture.text, options))
    },
  )
})

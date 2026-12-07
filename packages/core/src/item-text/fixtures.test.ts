import { describe, expect, test } from 'vitest'
import { parseGameVersion } from '../game-version.ts'
import { parseItemText } from './parse.ts'
import { listFixtures, readExpected, type Fixture } from './test-fixtures.ts'
import type { ParsedItem } from './types.ts'

const fixtures = listFixtures()
const SYNTHETIC = 'synthetic'
const LABEL_PART = ' · '

const WEAPONS = new Set(['Bows', 'Crossbows', 'Wands', 'Two Hand Maces'])
const ARMOUR = new Set(['Body Armours', 'Helmets', 'Gloves', 'Boots'])
const JEWELLERY = new Set(['Rings', 'Amulets', 'Belts'])

type Kind = (item: ParsedItem) => boolean

const isRareOf =
  (classes: ReadonlySet<string>): Kind =>
  item =>
    item.rarity === 'rare' && classes.has(item.itemClass ?? '')

const REQUIRED_CATEGORIES: readonly (readonly [string, string, Kind])[] = [
  ['rare weapon', '0.5.5/rare-bow-unmet.advanced', isRareOf(WEAPONS)],
  ['rare armour', '0.5.5/rare-body-armour.advanced', isRareOf(ARMOUR)],
  ['rare jewellery', '0.5.5/rare-ring-crafted.advanced', isRareOf(JEWELLERY)],
  ['unique', '0.5.5/unique-helmet.advanced', item => item.rarity === 'unique'],
  [
    'unique, plain',
    '0.5.5/unique-mace.plain',
    item => item.rarity === 'unique' && item.format === 'plain',
  ],
  ['magic', '0.5.5/charm-no-quality.advanced', item => item.rarity === 'magic'],
  ['normal', '0.1/normal-ring.plain', item => item.rarity === 'normal'],
  [
    'unidentified',
    'ee2/unidentified-base.either',
    item => item.flags.unidentified,
  ],
  [
    'corrupted',
    '0.5.5/rare-gloves-desecrated-corrupted.advanced',
    item => item.flags.corrupted,
  ],
  [
    'stackable currency',
    '0.5.5/currency-stack.either',
    item => item.rarity === 'currency' && item.stack !== undefined,
  ],
  [
    'gem',
    'ee2/meta-skill-gem.either',
    item => item.rarity === 'gem' && item.gem !== undefined,
  ],
  [
    'cannot use',
    'synthetic/cannot-use-rare-item.advanced',
    item => item.flags.cannotUse,
  ],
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

  test('FX4: every required category has a fixture of that kind, and both copy formats have one', () => {
    const wrong = REQUIRED_CATEGORIES.filter(([, name, isKind]) => {
      const fixture = fixtures.find(candidate => candidate.name === name)
      if (fixture === undefined) return true
      const result = parseItemText(fixture.text, optionsOf(fixture))
      return !result.ok || !isKind(result.item)
    }).map(([category, name]) => `${category}: ${name}`)
    expect(wrong).toEqual([])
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

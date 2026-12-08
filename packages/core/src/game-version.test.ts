import { describe, expect, test } from 'vitest'
import {
  compareGameVersions,
  GameVersionLabelError,
  parseGameVersion,
} from './index.ts'

describe('parseGameVersion', () => {
  test.each([
    ['0.5.5', '0.5.5', 'release'],
    ['0.5.2', '0.5.2', 'release'],
    ['0.5.1', '0.5.1', 'release'],
    ['0.5.0', '0.5.0', 'release'],
    ['0.4.0', '0.4.0', 'release'],
    ['0.5.5.10', '0.5.5', 'build'],
    ['PoE2 version 0.5.5.10', '0.5.5', 'build'],
    ['0.5.5 Patch Notes', '0.5.5', 'release'],
    ['0.5.5h Patch Notes', '0.5.5', 'letter'],
    ['0.5.5 Hotfix 10', '0.5.5', 'hotfix'],
    ['0.5.5f Restart', '0.5.5', 'maintenance'],
    ['0.5.3 Restart', '0.5.3', 'maintenance'],
    ['0.5.4e Maintenance', '0.5.4', 'maintenance'],
    ['1.0', '1.0.0', 'release'],
    ['1.0 Patch Notes', '1.0.0', 'release'],
    ['v0.4.0', '0.4.0', 'release'],
    ['3.30.0 Patch Notes', '3.30.0', 'release'],
    ['Path of Exile 2 0.2.0 Patch Notes', '0.2.0', 'release'],
    ['0.05.5', '0.5.5', 'release'],
    ['0.4.0 Hotfix', '0.4.0', 'hotfix'],
    ['0.4.0 Hotfix #2', '0.4.0', 'hotfix'],
    ['0.5.5-hotfix', '0.5.5', 'hotfix'],
    ['0.5.5hotfix', '0.5.5', 'hotfix'],
    ['0.5.5 Hotfix 10.1', '0.5.5', 'hotfix'],
    ['Patch Notes 0.5.5.', '0.5.5', 'release'],
    ['Patch Notes 0.5.5h.', '0.5.5', 'letter'],
    ['PoE2 version 0.5.5.10.', '0.5.5', 'build'],
  ])('reads %j as %s (%s)', (label, version, kind) => {
    expect(parseGameVersion(label)).toMatchObject({ version, label, kind })
  })

  test.each([
    ['0.5.5.10', { build: 10 }],
    ['0.5.5h Patch Notes', { letter: 'h' }],
    ['1.0.0B', { letter: 'b' }],
    ['1.0.0.1', { build: 1 }],
    ['1.0.0.0', { build: 0 }],
  ])('reads the build and letter of %j', (label, extra) => {
    expect(parseGameVersion(label)).toMatchObject(extra)
  })

  test.each(['0.5.2', '1.0', '0.5.5 Hotfix 10'])(
    'leaves build and letter out of %j',
    label => {
      const parsed = parseGameVersion(label)
      expect(parsed).not.toHaveProperty('build')
      expect(parsed).not.toHaveProperty('letter')
    },
  )

  test('keeps the label trimmed', () => {
    expect(parseGameVersion('  0.5.5 Patch Notes \n')).toEqual({
      version: '0.5.5',
      label: '0.5.5 Patch Notes',
      kind: 'release',
    })
  })

  test.each([
    'Server Maintenance',
    'Early Access',
    '',
    '   ',
    '0.5.5 to 0.5.6',
    '0.5.5.10a',
    '1.2.3.4.5',
  ])('refuses %j', label => {
    expect(() => parseGameVersion(label)).toThrow(GameVersionLabelError)
  })

  test('the error quotes the label', () => {
    expect(() => parseGameVersion('Server Maintenance')).toThrow(
      '"Server Maintenance"',
    )
  })
})

describe('compareGameVersions', () => {
  test('compares each part as a number', () => {
    expect(compareGameVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareGameVersions('0.9.0', '0.10.0')).toBeLessThan(0)
  })

  test('1.0.0 is higher than 0.5.5', () => {
    expect(compareGameVersions('1.0.0', '0.5.5')).toBeGreaterThan(0)
  })

  test('equal versions compare as 0', () => {
    expect(compareGameVersions('0.5.5', '0.5.5')).toBe(0)
  })

  test('sorts versions in release order', () => {
    expect(
      ['1.0.0', '0.4.0', '0.5.2', '0.5.0'].sort(compareGameVersions),
    ).toEqual(['0.4.0', '0.5.0', '0.5.2', '1.0.0'])
  })
})

import { describe, expect, test } from 'vitest'
import { readRequirements } from './requirements.ts'

function requirementsOf(...lines: string[]) {
  return readRequirements(lines).requirements
}

describe('readRequirements', () => {
  test('RQ1: level and an augmented attribute', () => {
    expect(requirementsOf('Requires: Level 51, 103 (augmented) Dex')).toEqual({
      level: 51,
      dexterity: 103,
      augmented: ['dexterity'],
      unmet: [],
      other: [],
      lines: ['Requires: Level 51, 103 (augmented) Dex'],
    })
  })

  test('RQ2: two augmented attributes, in order', () => {
    expect(
      requirementsOf(
        'Requires: Level 75, 67 (augmented) Str, 67 (augmented) Int',
      ),
    ).toMatchObject({
      level: 75,
      strength: 67,
      intelligence: 67,
      augmented: ['strength', 'intelligence'],
    })
  })

  test('RQ3: the full attribute word', () => {
    expect(requirementsOf('Requires: 113 Intelligence')).toMatchObject({
      intelligence: 113,
      other: [],
    })
  })

  test('RQ4: a second line of weapon kinds goes to other', () => {
    const requirements = requirementsOf(
      'Requires: Level 58, 103 Dex',
      'Requires: Spear, Bow, Crossbow',
    )
    expect(requirements.other).toEqual(['Spear', 'Bow', 'Crossbow'])
    expect(requirements.lines).toHaveLength(2)
  })

  test('RQ5: an unknown entry is kept in other', () => {
    expect(requirementsOf('Requires: Level 10, 5 Wibble')).toMatchObject({
      level: 10,
      other: ['5 Wibble'],
    })
  })

  test('RQ6: an unmet attribute', () => {
    expect(
      requirementsOf('Requires: Level 79, 89 (unmet) Str, 89 Dex'),
    ).toEqual({
      level: 79,
      strength: 89,
      dexterity: 89,
      augmented: [],
      unmet: ['strength'],
      other: [],
      lines: ['Requires: Level 79, 89 (unmet) Str, 89 Dex'],
    })
  })

  test('RQ7: an unmet level and an augmented attribute', () => {
    expect(
      requirementsOf('Requires: Level 90 (unmet), 125 (augmented) Int'),
    ).toMatchObject({
      level: 90,
      intelligence: 125,
      unmet: ['level'],
      augmented: ['intelligence'],
    })
  })

  test('RQ8: an unmet attribute with no level', () => {
    const requirements = requirementsOf('Requires: 78 (unmet) Intelligence')
    expect(requirements).toMatchObject({
      intelligence: 78,
      unmet: ['intelligence'],
    })
    expect('level' in requirements).toBe(false)
  })

  test('a line that is not a requirement is reported as unread', () => {
    const read = readRequirements(['Requires: Level 10', 'Something else'])
    expect(read.read).toEqual([0])
    expect(read.unread).toEqual([1])
  })
})

import { describe, expect, test } from 'vitest'
import {
  isFlagSection,
  readFlag,
  readGrantedSkill,
  readItemLevel,
  readNote,
  readSockets,
  readStack,
} from './flags.ts'

describe('flags and small sections', () => {
  test('F1–F6: Corrupted, Unidentified, Unidentified (Tier 4), Mirrored, Sanctified each set their flag', () => {
    expect(readFlag('Corrupted')).toEqual({ flag: 'corrupted' })
    expect(readFlag('Unidentified')).toEqual({ flag: 'unidentified' })
    expect(readFlag('Unidentified (Tier 4)')).toEqual({
      flag: 'unidentified',
      tier: 4,
    })
    expect(readFlag('Mirrored')).toEqual({ flag: 'mirrored' })
    expect(readFlag('Sanctified')).toEqual({ flag: 'sanctified' })
    expect(readFlag('Fractured Item')).toEqual({ flag: 'fractured' })
    expect(readFlag('Unmodifiable')).toEqual({ flag: 'unmodifiable' })
  })

  test('F7: a section with one unknown line is not a flag section', () => {
    expect(isFlagSection(['Corrupted', 'Fooed'])).toBe(false)
    expect(isFlagSection(['Corrupted', 'Fractured Item'])).toBe(true)
    expect(isFlagSection([])).toBe(false)
    expect(readFlag('corrupted')).toBeUndefined()
  })

  test('F8: item level', () => {
    expect(readItemLevel('Item Level: 80')).toBe(80)
    expect(readItemLevel('Item Level: high')).toBeUndefined()
  })

  test('F9: sockets', () => {
    expect(readSockets('Sockets: S S')).toEqual(['S', 'S'])
    expect(readSockets('Sockets: G G G G')).toEqual(['G', 'G', 'G', 'G'])
  })

  test('F10: stack size, with thousands commas', () => {
    expect(readStack('Stack Size: 7/20')).toEqual({ size: 7, max: 20 })
    expect(readStack('Stack Size: 1,448/40')).toEqual({ size: 1448, max: 40 })
    expect(readStack('Stack Size: lots')).toBeUndefined()
  })

  test('F11: a price note', () => {
    expect(readNote('Note: ~b/o 1 aug')).toBe('~b/o 1 aug')
  })

  test('F12: granted skills', () => {
    expect(readGrantedSkill('Grants Skill: Level 18 Cackling Companions')).toBe(
      'Level 18 Cackling Companions',
    )
    expect(readGrantedSkill('Grants Skill: Raise Shield')).toBe('Raise Shield')
  })

  test('F13: a line that names an Object member is not a flag', () => {
    for (const line of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      expect(readFlag(line), line).toBeUndefined()
      expect(isFlagSection([line]), line).toBe(false)
    }
  })

  test('F14: Twice Corrupted is its own flag line', () => {
    expect(readFlag('Twice Corrupted')).toEqual({ flag: 'twiceCorrupted' })
    expect(isFlagSection(['Twice Corrupted'])).toBe(true)
  })
})

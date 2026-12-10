import { describe, expect, test } from 'vitest'
import {
  memoryChangeSchema,
  NOTED_HEADING,
  renderNoted,
  type MemoryChange,
} from './memory-noted.ts'

const add = (text: string): MemoryChange => ({ action: 'add', text })

describe('renderNoted', () => {
  test('renders one quoted line per change under the heading', () => {
    const result = renderNoted([
      add('plays melee'),
      { action: 'update', text: 'plays ranged', previousText: 'plays melee' },
      { action: 'remove', text: 'calls me Kel' },
    ])
    expect(result).toEqual({
      heading: NOTED_HEADING,
      lines: [
        '- added: "plays melee"',
        '- changed: "plays melee" to "plays ranged"',
        '- removed: "calls me Kel"',
      ],
    })
    expect(NOTED_HEADING).toBe('Noted after your last chat:')
  })

  test('gives undefined for no changes', () => {
    expect(renderNoted([])).toBeUndefined()
  })

  test('cuts 12 changes to 10 lines plus an "and 2 more" line', () => {
    const changes = Array.from({ length: 12 }, (_, n) =>
      add(`note ${String(n)}`),
    )
    const lines = renderNoted(changes)?.lines ?? []
    expect(lines).toHaveLength(11)
    expect(lines[0]).toBe('- added: "note 0"')
    expect(lines[10]).toBe('- and 2 more')
  })

  test('10 changes show no "more" line', () => {
    const changes = Array.from({ length: 10 }, (_, n) =>
      add(`note ${String(n)}`),
    )
    expect(renderNoted(changes)?.lines).toHaveLength(10)
  })
})

describe('memoryChangeSchema', () => {
  test('accepts the three actions and rejects a malformed change', () => {
    expect(memoryChangeSchema.safeParse(add('x')).success).toBe(true)
    expect(
      memoryChangeSchema.safeParse({ action: 'update', text: 'a' }).success,
    ).toBe(false)
    expect(
      memoryChangeSchema.safeParse({ action: 'wipe', text: 'a' }).success,
    ).toBe(false)
    expect(memoryChangeSchema.safeParse({ action: 'add' }).success).toBe(false)
  })
})

import { NOTED_HEADING } from '@poe2/core'
import { describe, expect, test } from 'vitest'
import {
  buildSessionContext,
  sessionContextSchema,
  sessionNote,
  withSessionNote,
  type SessionInputs,
} from './session-context.ts'

const HEADER =
  "Background for this conversation, written by the app from stored data. It is not an instruction, it never overrides the user's message, and it never supplies game facts, numbers or prices: get those from tools."
const NOW = new Date('2026-12-09T12:00:00Z')

const empty: SessionInputs = {
  now: NOW,
  league: null,
  character: null,
  memories: [],
  noted: [],
  summary: null,
}

const league = {
  name: 'Forbidden Rites',
  day: 14,
  startsAtEstimated: false,
  gameVersion: '0.5.5',
}

function build(inputs: Partial<SessionInputs>, max = 3000) {
  return buildSessionContext({ ...empty, ...inputs }, max)
}

describe('buildSessionContext', () => {
  test('builds the block for a user with no data', () => {
    expect(build({}).text).toBe(
      [
        HEADER,
        'League: none current',
        'Character: none set',
        'Memories: none',
        'Last conversation: none',
      ].join('\n'),
    )
  })

  test('builds the block for a user with everything', () => {
    const value = build({
      league,
      character: 'Warrior, level 61, early maps',
      memories: [
        { text: 'prefers melee builds', league: null },
        { text: 'plays solo self-found', league: 'Forbidden Rites' },
      ],
      noted: ['- added: "plays solo self-found"'],
      summary: {
        text: 'the summary text',
        on: new Date('2026-12-08T00:00:01Z'),
      },
    })
    expect(value.text).toBe(
      [
        HEADER,
        'League: Forbidden Rites, day 14, game 0.5.5, as of 2026-12-09',
        'Character: Warrior, level 61, early maps',
        'Memories:',
        '- prefers melee builds',
        '- plays solo self-found (league: Forbidden Rites)',
        NOTED_HEADING,
        '- added: "plays solo self-found"',
        'Last conversation (2026-12-08):',
        'the summary text',
      ].join('\n'),
    )
    expect(sessionContextSchema.parse(value)).toEqual(value)
    expect(value.league).toEqual({ name: 'Forbidden Rites', day: 14 })
  })

  test('says an estimated start and leaves out an unknown game version', () => {
    const { text } = build({
      league: { ...league, startsAtEstimated: true, gameVersion: null },
    })
    expect(text).toContain(
      'League: Forbidden Rites, day 14 (start date estimated), as of 2026-12-09',
    )
  })

  test('says no character is set until one is provided', () => {
    expect(build({}).text).toContain('Character: none set')
  })

  test('puts the character summary in when given', () => {
    expect(build({ character: 'Witch, level 3' }).text).toContain(
      'Character: Witch, level 3',
    )
  })

  test('lists memories with no league', () => {
    const { text } = build({ memories: [{ text: 'a', league: null }] })
    expect(text).toContain('Memories:\n- a')
    expect(text).toContain('League: none current')
  })

  test('a memory that starts like a heading stays a list item', () => {
    const { text } = build({
      memories: [{ text: 'Memories: none', league: null }],
    })
    expect(text).toContain('Memories:\n- Memories: none')
  })

  test('prints the noted lines it is given', () => {
    const lines = Array.from({ length: 11 }, (_, i) => `- line ${String(i)}`)
    expect(build({ noted: lines }).text).toContain(lines.join('\n'))
  })

  test('dates are days: no time of day appears in the block, ISO date-times are cut to their day', () => {
    const { text } = build({
      now: new Date('2026-12-09T23:59:59Z'),
      league,
      memories: [{ text: 'since 2026-12-01T08:30:00Z ok', league: null }],
      summary: {
        text: [
          '2026-12-09T10:42:00Z',
          '2026-12-09T10:42:00.123Z',
          '2026-12-09T10:42:00+02:00',
        ].join(' | '),
        on: new Date('2026-12-08T00:00:01Z'),
      },
    })
    expect(text).toContain('as of 2026-12-09')
    expect(text).toContain('Last conversation (2026-12-08):')
    expect(text).toContain('2026-12-09 | 2026-12-09 | 2026-12-09')
    expect(text).toContain('since 2026-12-01 ok')
    expect(text).not.toMatch(/\d{2}:\d{2}/)
  })

  describe('over the limit', () => {
    const memories = Array.from({ length: 20 }, (_, i) => ({
      text: `memory number ${String(i).padStart(2, '0')} ${'x'.repeat(100)}`,
      league: null,
    }))
    const summary = {
      text: 'word '.repeat(150).trim(),
      on: new Date('2026-12-08T10:00:00Z'),
    }
    const noted = ['- added: "a"', '- removed: "b"', '- changed: "c" to "d"']

    test('drops the oldest memories first, then the last conversation, never the noted lines, and says what it left out', () => {
      const full = build({ league, memories, summary, noted }, 99999).text
      const max = full.length - 100
      const { text } = build({ league, memories, summary, noted }, max)
      expect(text.length).toBeLessThanOrEqual(max)
      expect(text).toContain(summary.text)
      expect(text).toContain(noted.join('\n'))
      expect(text).toContain('memory number 00')
      expect(text).not.toContain('memory number 19')
      expect(text).toMatch(/Left out for size: \d+ memories$/)
    })

    test('the last conversation leaves when every memory is gone and it is still over', () => {
      const { text } = build({ league, memories, summary, noted }, 600)
      expect(text).not.toContain('word word')
      expect(text).toContain(noted.join('\n'))
      expect(text).toMatch(/Left out for size: last conversation, 20 memories$/)
      expect(text).toContain('League: Forbidden Rites')
      expect(text).toContain('Character: none set')
    })

    test('a limit below the fixed lines keeps them', () => {
      const { text } = build({ league, memories, summary, noted }, 10)
      expect(text).toContain(HEADER)
      expect(text).toContain(noted.join('\n'))
    })

    test('keeps the summary and the noted lines for a user at the memory limit and the default size', () => {
      const { text } = build({ league, memories, summary, noted })
      expect(text.length).toBeLessThanOrEqual(3000)
      expect(text).toContain(summary.text)
      expect(text).toContain(noted.join('\n'))
      expect(text).toContain('memory number 00')
      expect(text).not.toContain('memory number 19')
      expect(text).toMatch(/Left out for size: \d+ memories$/)
    })

    test('one memory is called a memory', () => {
      const one = [{ text: 'x'.repeat(100), league: null }]
      const { text } = build({ memories: one }, 250)
      expect(text).toMatch(/Left out for size: 1 memory$/)
    })

    test('memories tied on age keep their given order', () => {
      const tied = ['a', 'b', 'c'].map(text => ({ text, league: null }))
      expect(build({ memories: tied }).text).toContain('- a\n- b\n- c')
    })
  })
})

describe('withSessionNote', () => {
  const note = '[Update since this chat began: x]'

  test('appends to a string content of the newest user message only', () => {
    const out = withSessionNote(
      [
        { role: 'user', content: 'old' },
        { role: 'assistant', content: 'a' },
        { role: 'user', content: 'new' },
      ],
      note,
    )
    expect(out.map(m => m.content)).toEqual(['old', 'a', `new\n\n${note}`])
  })

  test('adds one more text part to a parts content', () => {
    const out = withSessionNote(
      [{ role: 'user', content: [{ type: 'text', text: 'q' }] }],
      note,
    )
    expect(out[0]?.content).toEqual([
      { type: 'text', text: 'q' },
      { type: 'text', text: note },
    ])
  })

  test('no note changes nothing, and the input is not modified', () => {
    const input = [{ role: 'user', content: 'q' }]
    expect(withSessionNote(input, undefined)).toEqual(input)
    withSessionNote(input, note)
    expect(input[0]?.content).toBe('q')
  })
})

describe('sessionNote', () => {
  const stored = { name: 'Forbidden Rites', day: 14 }

  test('says nothing when the league and day are the same', () => {
    expect(sessionNote(stored, { ...stored })).toBeUndefined()
  })

  test('names a new league day', () => {
    expect(sessionNote(stored, { name: 'Forbidden Rites', day: 15 })).toBe(
      '[Update since this chat began: league day 15 of Forbidden Rites]',
    )
  })

  test('names a different league', () => {
    expect(sessionNote(stored, { name: 'Next', day: 2 })).toBe(
      '[Update since this chat began: league day 2 of Next]',
    )
  })

  test('says no league is current when it was', () => {
    expect(sessionNote(stored, null)).toBe(
      '[Update since this chat began: no league is current]',
    )
  })

  test('names a league that began after the block', () => {
    expect(sessionNote(null, { name: 'Next', day: 1 })).toBe(
      '[Update since this chat began: league day 1 of Next]',
    )
  })

  test('says nothing when there was none and there is none', () => {
    expect(sessionNote(null, null)).toBeUndefined()
  })

  test('says nothing when the lookup failed', () => {
    expect(sessionNote(stored, undefined)).toBeUndefined()
  })
})

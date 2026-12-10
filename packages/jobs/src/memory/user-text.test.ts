import { describe, expect, test } from 'vitest'
import {
  USER_TEXT_MAX_CHARS,
  userTextOf,
  type PathMessage,
} from './user-text.ts'

const text = (id: string, role: string, value: string): PathMessage => ({
  id,
  role,
  parts: [{ type: 'text', text: value }],
})

const ITEM_ID = '0195f8a0-0000-7000-8000-000000000009'

describe('userTextOf', () => {
  test('reads only the text the user wrote, never a pasted item', () => {
    const messages: PathMessage[] = [
      text('1', 'user', 'I play melee'),
      {
        id: '2',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'You prefer cold builds' },
          { type: 'reasoning', text: 'thinking' },
          { type: 'tool-league_state', output: { day: 3 } },
          { type: 'source-url', url: 'https://x.test' },
        ],
      },
      {
        id: '3',
        role: 'user',
        parts: [
          { type: 'text', text: 'what is this worth' },
          { type: 'file', url: 'data:x' },
          {
            type: 'data-pasted-item',
            data: { id: ITEM_ID, text: 'RAW ITEM TEXT', summary: 'Rare Ring' },
          },
        ],
      },
    ]
    const { fresh, earlier } = userTextOf(messages)
    expect(earlier).toBe('')
    expect(fresh).toContain('I play melee')
    expect(fresh).toContain('what is this worth')
    for (const banned of [
      ITEM_ID,
      'Rare Ring',
      'cold builds',
      'thinking',
      'day',
      'x.test',
      'RAW ITEM TEXT',
    ]) {
      expect(fresh).not.toContain(banned)
    }
  })

  test('splits new text from already reviewed text; with no cut everything is new', () => {
    const messages = [text('1', 'user', 'old'), text('2', 'user', 'new')]
    expect(userTextOf(messages, new Set(['2']))).toEqual({
      fresh: 'new',
      earlier: 'old',
    })
    expect(userTextOf(messages).fresh).toContain('old')
  })

  test('no user text gives empty strings', () => {
    expect(userTextOf([text('1', 'assistant', 'hello')])).toEqual({
      fresh: '',
      earlier: '',
    })
  })

  test('keeps the newest messages within the cap, cut at a message boundary', () => {
    const messages = ['a', 'b', 'c'].map((id, n) =>
      text(id, 'user', String(n).repeat(5000)),
    )
    const { fresh } = userTextOf(messages)
    expect(fresh.length).toBeLessThanOrEqual(USER_TEXT_MAX_CHARS)
    expect(fresh).toContain('2'.repeat(5000))
    expect(fresh).toContain('1'.repeat(5000))
    expect(fresh).not.toContain('0')
  })

  test('one message over the cap keeps its end', () => {
    const { fresh } = userTextOf([text('1', 'user', 'x'.repeat(20_000))])
    expect(fresh).toHaveLength(USER_TEXT_MAX_CHARS)
  })
})

import { describe, expect, test } from 'vitest'
import {
  checkPasteBody,
  checkPasteFields,
  checkPasteInput,
  MAX_PASTE_BYTES,
  pasteJobData,
  type PasteIssue,
} from './paste-input.ts'

const NOW = new Date('2026-12-12T00:00:00Z')
const URL_OK = 'https://www.pathofexile.com/forum/view-thread/4016665'
const fields = {
  url: URL_OK,
  title: '0.5.5h Patch Notes',
  date: '2026-12-01',
}
const input = {
  ...fields,
  format: 'html' as const,
  body: Buffer.from('<h3>x</h3>'),
  replace: false,
}

function issuesOf(result: object): PasteIssue[] {
  if (!('issues' in result)) throw new Error('expected issues')
  return (result as { issues: PasteIssue[] }).issues
}

describe('checkPasteInput', () => {
  test('P1: a valid paste gives the thread, host, label and a date-only flag', () => {
    expect(checkPasteInput(input, NOW)).toEqual({
      threadId: 4016665,
      host: 'www.pathofexile.com',
      title: '0.5.5h Patch Notes',
      label: '0.5.5h',
      date: new Date('2026-12-01T00:00:00Z'),
      dateOnly: true,
      format: 'html',
      bytes: input.body,
      replace: false,
    })
  })

  test.each([
    [
      'http://www.pathofexile.com/forum/view-thread/1',
      /^must start with https/,
    ],
    [
      'https://example.com/forum/view-thread/1',
      /^must be on .*, not example\.com$/,
    ],
    [
      'https://www.pathofexile.com/forum/view-post/26893395',
      /^must be the thread URL \(…\/forum\/view-thread\/<id>\), not a post URL$/,
    ],
  ])('P2: url %s is an issue with no flag in the message', (url, message) => {
    const [issue] = issuesOf(checkPasteInput({ ...input, url }, NOW))
    expect(issue).toMatchObject({ field: 'url' })
    expect(issue?.message).toMatch(message)
    expect(issue?.message).not.toContain('--')
  })

  test('P3: a title that is not a patch note is an issue', () => {
    expect(
      issuesOf(checkPasteInput({ ...input, title: 'Server Maintenance' }, NOW)),
    ).toEqual([
      {
        field: 'title',
        message: 'is not a PoE2 patch-note title: Server Maintenance',
      },
    ])
  })

  test.each(['2024-11-30', '2026-12-13T00:00:01Z'])(
    'P4: date %s is out of range',
    date => {
      const [issue] = issuesOf(checkPasteInput({ ...input, date }, NOW))
      expect(issue).toMatchObject({ field: 'date' })
      expect(issue?.message).toMatch(/^must be between 2024-12-01/)
    },
  )

  test.each(['', ' \n\t'])('P5: body %j is empty', text => {
    expect(
      issuesOf(checkPasteInput({ ...input, body: Buffer.from(text) }, NOW)),
    ).toEqual([{ field: 'body', message: 'is empty' }])
  })

  test('P6: 1,000,000 bytes of 500,000 é are accepted', () => {
    const body = Buffer.from('é'.repeat(500_000))
    expect(body.length).toBe(MAX_PASTE_BYTES)
    expect(checkPasteInput({ ...input, body }, NOW)).toMatchObject({
      bytes: body,
    })
  })

  test('P7: 1,000,001 bytes are refused', () => {
    expect(
      issuesOf(
        checkPasteInput(
          { ...input, body: Buffer.alloc(MAX_PASTE_BYTES + 1, 'a') },
          NOW,
        ),
      ),
    ).toEqual([{ field: 'body', message: 'is larger than 1000000 bytes' }])
  })

  test('P8: a bad URL, title and date are three issues in field order', () => {
    expect(
      issuesOf(
        checkPasteInput(
          { ...input, url: 'nope', title: 'x', date: 'soon' },
          NOW,
        ),
      ).map(issue => issue.field),
    ).toEqual(['url', 'title', 'date'])
  })

  test('a bad field and a bad body are listed together', () => {
    expect(
      issuesOf(
        checkPasteInput({ ...input, title: 'x', body: Buffer.alloc(0) }, NOW),
      ).map(issue => issue.field),
    ).toEqual(['title', 'body'])
  })

  test('P9: runs of spaces in the title are collapsed', () => {
    expect(
      checkPasteInput({ ...input, title: '  0.5.5h   Patch  Notes ' }, NOW),
    ).toMatchObject({ title: '0.5.5h Patch Notes' })
  })
})

describe('checkPasteFields and checkPasteBody', () => {
  test('P11: fields check without a body', () => {
    expect(checkPasteFields(fields, NOW)).toMatchObject({ threadId: 4016665 })
  })

  test('an empty field is required', () => {
    expect(
      issuesOf(checkPasteFields({ url: '', title: '', date: '' }, NOW)),
    ).toEqual([
      { field: 'url', message: 'is required' },
      { field: 'title', message: 'is required' },
      { field: 'date', message: 'is required' },
    ])
  })

  test.each([
    ['', 'is empty'],
    ['  ', 'is empty'],
    ['a'.repeat(MAX_PASTE_BYTES + 1), 'is larger than 1000000 bytes'],
  ])('P12: checkPasteBody of %j.length', (text, message) => {
    expect(checkPasteBody(Buffer.from(text)).issues).toEqual([
      { field: 'body', message },
    ])
  })
})

describe('pasteJobData', () => {
  test('builds the job data with an ISO date', () => {
    const checked = checkPasteInput(input, NOW)
    if ('issues' in checked) throw new Error('unexpected')
    expect(pasteJobData(checked, 'f'.repeat(64))).toEqual({
      rawHash: 'f'.repeat(64),
      format: 'html',
      threadId: 4016665,
      host: 'www.pathofexile.com',
      title: '0.5.5h Patch Notes',
      date: '2026-12-01T00:00:00.000Z',
      dateOnly: true,
      replace: false,
    })
  })
})

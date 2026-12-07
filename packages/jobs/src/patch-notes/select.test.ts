import type { ActivityItem } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import type { PatchNotePost } from './rules.ts'
import {
  FLOOR,
  pagingSince,
  pagingStop,
  PatchNoteFeedError,
  selectNotes,
  type StoredNote,
} from './select.ts'

const TITLE = {
  label: '0.5.5h',
  version: '0.5.5',
  kind: 'letter' as const,
  confirms: false,
}

function note(
  id: number,
  threadId = 1,
  time = '2026-11-17T12:00:00Z',
): PatchNotePost {
  return {
    post: {
      id,
      thread_id: threadId,
      thread_title: '0.5.5h Patch Notes',
      forum_id: 2212,
      forum_name: 'Early Access Patch Notes',
      poster: 'Someone_GGG',
      time,
      body_html: 'Synthetic.',
      host: 'www.pathofexile.com',
    },
    title: TITLE,
  }
}

function stored(entries: Record<string, StoredNote>) {
  return new Map(Object.entries(entries))
}

const ids = (posts: PatchNotePost[]) => posts.map(each => each.post.id)

describe('selectNotes', () => {
  test('S1: one thread, one post is kept', () => {
    expect(selectNotes([note(10)], new Map())).toEqual({
      notes: [note(10)],
      skipped: { reply: 0, pinned: 0 },
    })
  })

  test('a staff reply inside a patch-note thread is not a note', () => {
    const { notes, skipped } = selectNotes(
      [note(10), note(30), note(20)],
      new Map(),
    )
    expect(ids(notes)).toEqual([10])
    expect(skipped).toEqual({ reply: 2, pinned: 0 })
  })

  test('S3: a newer post of a stored thread is a reply', () => {
    const result = selectNotes(
      [note(30)],
      stored({ 'thread:1': { postId: 10, via: 'gggtracker', pinned: false } }),
    )
    expect(result).toEqual({ notes: [], skipped: { reply: 1, pinned: 0 } })
  })

  test('S4: an opening post older than the stored reply replaces it', () => {
    const result = selectNotes(
      [note(10)],
      stored({ 'thread:1': { postId: 30, via: 'gggtracker', pinned: false } }),
    )
    expect(ids(result.notes)).toEqual([10])
  })

  test('S5: the same post on two pages is kept once', () => {
    expect(selectNotes([note(10), note(10)], new Map())).toEqual({
      notes: [note(10)],
      skipped: { reply: 0, pinned: 0 },
    })
  })

  test('S6: a pinned row is skipped', () => {
    const result = selectNotes(
      [note(10)],
      stored({ 'thread:1': { postId: null, via: 'paste', pinned: true } }),
    )
    expect(result).toEqual({ notes: [], skipped: { reply: 0, pinned: 1 } })
  })

  test('S12: a pinned row counts as pinned, not reply, when its post id is lower', () => {
    const result = selectNotes(
      [note(10)],
      stored({ 'thread:1': { postId: 5, via: 'paste', pinned: true } }),
    )
    expect(result).toEqual({ notes: [], skipped: { reply: 0, pinned: 1 } })
  })

  test('S7: notes at the same time are ordered by post id', () => {
    const { notes } = selectNotes(
      [note(3, 3), note(1, 1), note(2, 2)],
      new Map(),
    )
    expect(ids(notes)).toEqual([1, 2, 3])
  })

  test('S8: notes are ordered oldest first', () => {
    const { notes } = selectNotes(
      [
        note(1, 1, '2026-11-17T12:00:00Z'),
        note(2, 2, '2026-11-17T10:00:00Z'),
        note(3, 3, '2026-11-17T11:00:00Z'),
      ],
      new Map(),
    )
    expect(ids(notes)).toEqual([2, 3, 1])
  })

  test('S8: times with different offsets are compared as instants', () => {
    const { notes } = selectNotes(
      [
        note(1, 1, '2026-11-17T10:00:00-08:00'),
        note(2, 2, '2026-11-17T17:00:00Z'),
      ],
      new Map(),
    )
    expect(ids(notes)).toEqual([2, 1])
  })

  test('S9: a post equal to the stored post id is kept', () => {
    const result = selectNotes(
      [note(10)],
      stored({ 'thread:1': { postId: 10, via: 'gggtracker', pinned: false } }),
    )
    expect(ids(result.notes)).toEqual([10])
  })

  test('S10: nothing in, nothing out', () => {
    expect(selectNotes([], new Map())).toEqual({
      notes: [],
      skipped: { reply: 0, pinned: 0 },
    })
  })

  test('S11: a stored pasted row without a post id does not make the feed post a reply', () => {
    const result = selectNotes(
      [note(10)],
      stored({ 'thread:1': { postId: null, via: 'paste', pinned: false } }),
    )
    expect(ids(result.notes)).toEqual([10])
  })
})

describe('pagingSince', () => {
  test.each([
    ['B1', null, '2026-05-01T00:00:00.000Z'],
    ['B2', '2026-12-06T10:00:00Z', '2026-11-22T10:00:00.000Z'],
    ['B3', '2026-05-10T00:00:00Z', '2026-05-01T00:00:00.000Z'],
    ['B4', '2026-05-15T00:00:00Z', '2026-05-01T00:00:00.000Z'],
    ['B5', '2027-01-20T00:00:00Z', '2027-01-06T00:00:00.000Z'],
  ])('%s: last success %s → %s', (_id, last, expected) => {
    expect(
      pagingSince({
        lastSuccessStart: last === null ? null : new Date(last),
      }).toISOString(),
    ).toBe(expected)
  })

  test('the floor is 2026-05-01', () => {
    expect(FLOOR.toISOString()).toBe('2026-05-01T00:00:00.000Z')
  })
})

describe('pagingStop', () => {
  const since = new Date('2026-11-22T10:00:00Z')
  const margin = '2026-11-15T10:00:00Z'

  function page(
    times: string[],
    next: { next?: string | null } = { next: 'cursor-2' },
    extra: ActivityItem[] = [],
  ) {
    return {
      activity: [
        ...times.map(time => ({
          type: 'forum_post',
          data: note(1, 1, time).post,
        })),
        ...extra,
      ],
      ...next,
    }
  }

  const options = { since, seenCursors: new Set<string>(), pageCount: 1 }

  test('P1: an oldest post inside the margin continues', () => {
    expect(
      pagingStop(
        page(['2026-11-20T00:00:00Z', '2026-11-16T00:00:00Z']),
        options,
      ),
    ).toBe('continue')
  })

  test('P2: an oldest post before since − 7 d stops', () => {
    expect(
      pagingStop(
        page(['2026-11-20T00:00:00Z', '2026-11-15T09:59:59Z']),
        options,
      ),
    ).toBe('stop')
  })

  test.each([
    ['missing', {}],
    ['null', { next: null }],
  ])('P3: next %s stops', (_name, next) => {
    expect(pagingStop(page(['2026-11-20T00:00:00Z'], next), options)).toBe(
      'stop',
    )
  })

  test('P4: a page with no items stops', () => {
    expect(pagingStop({ activity: [], next: 'x' }, options)).toBe('stop')
  })

  test('P5: a page of reddit items only continues', () => {
    const reddit: ActivityItem = { type: 'reddit_comment', data: {} }
    expect(pagingStop(page([], { next: 'cursor-2' }, [reddit]), options)).toBe(
      'continue',
    )
  })

  test('P6: a cursor seen before throws', () => {
    expect(() =>
      pagingStop(page(['2026-11-20T00:00:00Z'], { next: 'cursor-1' }), {
        ...options,
        seenCursors: new Set(['cursor-1']),
      }),
    ).toThrow(
      new PatchNoteFeedError(
        'gggtracker paging returned the same cursor twice',
      ),
    )
  })

  test('P7: page 200 without reaching since throws', () => {
    expect(() =>
      pagingStop(page(['2026-11-20T00:00:00Z']), {
        ...options,
        pageCount: 200,
      }),
    ).toThrow(
      new PatchNoteFeedError(
        'gggtracker paging passed 200 pages before 2026-11-22T10:00:00.000Z',
      ),
    )
    expect(
      pagingStop(page(['2026-11-20T00:00:00Z']), {
        ...options,
        pageCount: 199,
      }),
    ).toBe('continue')
  })

  test('P7: page 200 that reaches since stops without throwing', () => {
    expect(
      pagingStop(page(['2026-11-01T00:00:00Z']), {
        ...options,
        pageCount: 200,
      }),
    ).toBe('stop')
  })

  test('P8: an oldest post exactly at since − 7 d continues', () => {
    expect(pagingStop(page([margin]), options)).toBe('continue')
  })

  test('a forum post time with an offset is compared as an instant', () => {
    expect(pagingStop(page(['2026-11-15T02:00:00-08:00']), options)).toBe(
      'continue',
    )
    expect(pagingStop(page(['2026-11-15T01:59:59-08:00']), options)).toBe(
      'stop',
    )
  })
})

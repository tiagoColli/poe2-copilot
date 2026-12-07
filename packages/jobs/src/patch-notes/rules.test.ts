import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gggtracker, isForumPostItem, type ActivityItem } from '@poe2/sources'
import { describe, expect, test } from 'vitest'
import {
  classifyPost,
  FLOOR_THREAD_ID,
  isPatchNoteForum,
  matchPatchNoteTitle,
  type PatchNotePost,
} from './rules.ts'
import { selectNotes } from './select.ts'

function forumPost(overrides: Record<string, unknown> = {}): ActivityItem {
  return {
    type: 'forum_post',
    data: {
      id: 26893395,
      thread_id: 4016665,
      thread_title: '0.5.5h Patch Notes',
      forum_id: 2212,
      forum_name: 'Early Access Patch Notes',
      poster: 'Someone_GGG',
      time: '2026-11-17T15:23:33-08:00',
      body_html: 'Synthetic.',
      host: 'www.pathofexile.com',
      ...overrides,
    },
  }
}

describe('matchPatchNoteTitle', () => {
  test.each([
    ['T1', '0.5.5 Patch Notes', '0.5.5', '0.5.5', 'release', true],
    ['T2', '0.5.5h Patch Notes', '0.5.5h', '0.5.5', 'letter', false],
    ['T3', '0.5.5 Hotfix 10', '0.5.5', '0.5.5', 'hotfix', false],
    ['T4', '0.5.5 Hotfix', '0.5.5', '0.5.5', 'hotfix', false],
    [
      'T5',
      '0.5.0b Hotfix 14 (Rolled back)',
      '0.5.0b',
      '0.5.0',
      'hotfix',
      false,
    ],
    ['T6', '0.5.5f Restart', '0.5.5f', '0.5.5', 'maintenance', false],
    ['T7', '0.5.4e Maintenance', '0.5.4e', '0.5.4', 'maintenance', false],
    [
      'T8',
      '0.5.2 Patch Notes (restartless)',
      '0.5.2',
      '0.5.2',
      'release',
      true,
    ],
    [
      'T9',
      'Content Update 0.5.0 — Path of Exile 2: Return of the Ancients',
      '0.5.0',
      '0.5.0',
      'release',
      true,
    ],
    [
      'T10',
      'Content Update 1.0.0 – Path of Exile 2',
      '1.0.0',
      '1.0.0',
      'release',
      true,
    ],
    ['T11', 'Content Update 1.0', '1.0', '1.0.0', 'release', true],
    ['T12', '1.0 Patch Notes', '1.0', '1.0.0', 'release', true],
    ['T13', '1.0.0b Patch Notes', '1.0.0b', '1.0.0', 'letter', false],
    ['T18', '  0.5.5   Patch  Notes ', '0.5.5', '0.5.5', 'release', true],
    ['T19', '0.5.5 patch notes', '0.5.5', '0.5.5', 'release', true],
    ['T20', '0.5.5 Patch Notes Preview', '0.5.5', '0.5.5', 'release', false],
    ['T23', '0.5.0b Incident Report', '0.5.0b', '0.5.0', 'letter', false],
    ['T24', '0.5 Patch Notes', '0.5', '0.5.0', 'release', true],
    ['T25', '0.5.5H Patch Notes', '0.5.5h', '0.5.5', 'letter', false],
    [
      'content update with a hyphen',
      'Content Update 0.5.0 - x',
      '0.5.0',
      '0.5.0',
      'release',
      true,
    ],
    [
      'content update with other words',
      'Content Update 0.5.0 Teaser',
      '0.5.0',
      '0.5.0',
      'release',
      false,
    ],
  ])('%s: %s', (_id, title, label, version, kind, confirms) => {
    expect(matchPatchNoteTitle(title)).toEqual({
      label,
      version,
      kind,
      confirms,
    })
  })

  test.each([
    ['T14', 'Server Maintenance'],
    ['T15', '3.30.0e Patch Notes'],
    ['T16', 'Content Update 3.30.0 — Path of Exile: Secrets of the Atlas'],
    ['T17', 'Patch Notes 0.5.5'],
    ['T21', '0.5.5 Patch Notes (0.5.5b)'],
    ['T22', '10.0.0 Patch Notes'],
    ['a token glued to a word', '0.5.5Patch Notes'],
    ['an empty title', ''],
  ])('%s: %s is not a patch note', (_id, title) => {
    expect(matchPatchNoteTitle(title)).toBeNull()
  })
})

describe('forum, host and thread rules', () => {
  test.each([
    ['R1', 2212, 'Early Access Patch Notes', true],
    ['R1b', 2212, '', true],
    ['R2', 366, 'Patch Notes', true],
    ['R3', 723, 'Xbox Patch Notes', false],
    ['R4', 1374, 'PlayStation Patch Notes', false],
    ['R5', 2294, 'パッチノート', false],
    ['R6', 2211, 'Announcements', false],
    ['R7', 2400, 'Path of Exile 2 Patch Notes', true],
    ['R8', 2401, 'PoE2 Console Patch Notes', false],
  ])('%s: forum %i %s', (_id, forumId, forumName, expected) => {
    expect(isPatchNoteForum(forumId, forumName)).toBe(expected)
  })

  test('R2: the PoE1 forum passes, and the title rule drops its 3.x notes', () => {
    expect(
      classifyPost(
        forumPost({
          forum_id: 366,
          forum_name: 'Patch Notes',
          thread_title: '3.30.0e Patch Notes',
        }),
      ),
    ).toEqual({ skip: 'title' })
  })

  test('R9: a post on another host is skipped as host', () => {
    expect(classifyPost(forumPost({ host: 'ru.pathofexile.com' }))).toEqual({
      skip: 'host',
    })
  })

  test('R10: a thread below the floor is skipped as old-thread, the floor thread passes', () => {
    expect(classifyPost(forumPost({ thread_id: FLOOR_THREAD_ID - 1 }))).toEqual(
      { skip: 'old-thread' },
    )
    expect(
      classifyPost(forumPost({ thread_id: FLOOR_THREAD_ID })),
    ).toMatchObject({
      note: { post: { thread_id: FLOOR_THREAD_ID } },
    })
  })

  test('a title with two versions is skipped as unparsable', () => {
    expect(
      classifyPost(forumPost({ thread_title: '0.5.5 Patch Notes (0.5.5b)' })),
    ).toEqual({ skip: 'unparsable' })
  })

  test('a reddit item is skipped as type', () => {
    expect(classifyPost({ type: 'reddit_comment', data: {} })).toEqual({
      skip: 'type',
    })
  })

  test('a kept post carries its title match', () => {
    expect(classifyPost(forumPost())).toEqual({
      note: {
        post: expect.objectContaining({ id: 26893395 }) as unknown,
        title: {
          label: '0.5.5h',
          version: '0.5.5',
          kind: 'letter',
          confirms: false,
        },
      },
    })
  })
})

describe('the filter fixture', () => {
  const page = gggtracker.endpoints.activity.response.parse(
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, 'fixtures', 'activity-filter.json'),
        'utf8',
      ),
    ),
  )

  test('the filter fixture keeps exactly the PoE2 notes', () => {
    const kept: PatchNotePost[] = []
    const skips: [string, string][] = []
    for (const item of page.activity) {
      const result = classifyPost(item)
      if ('note' in result) kept.push(result.note)
      else {
        const name = isForumPostItem(item)
          ? `${item.data.thread_title} (${String(item.data.forum_id)})`
          : item.type
        skips.push([name, result.skip])
      }
    }
    const { notes, skipped } = selectNotes(kept, new Map())
    expect(notes.map(note => note.post.thread_title)).toEqual([
      'Content Update 0.5.0 — Path of Exile 2: Return of the Ancients',
      '0.5.5 Patch Notes',
      '0.5.5 Hotfix 10',
      '0.5.5h Patch Notes',
    ])
    expect(notes.map(note => note.post.id)).toEqual([
      26639681, 26800000, 26880148, 26893395,
    ])
    expect(skipped).toEqual({ reply: 1, pinned: 0 })
    expect(skips).toEqual([
      ['reddit_comment', 'type'],
      [
        'Confused about buying beta, but not having early access (584)',
        'forum',
      ],
      ['0.5.5c パッチノート (2294)', 'forum'],
      ['0.5.0b Incident Report (2211)', 'forum'],
      ['Server Maintenance (1374)', 'forum'],
      ['[Xbox] 3.30.0e Patch Notes (723)', 'forum'],
      ['3.30.0e Patch Notes (366)', 'title'],
      ['Server Maintenance (2212)', 'title'],
    ])
  })
})

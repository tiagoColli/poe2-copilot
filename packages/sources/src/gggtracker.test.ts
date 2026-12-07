import { readFileSync } from 'node:fs'
import type { CachedResponse } from '@poe2/core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ZodError } from 'zod'
import { SourceSchemaError } from './errors.ts'
import { fetchSource, type SourceHttp } from './fetch.ts'
import {
  activityStandIn,
  fixturePath,
  scrubActivityBodies,
} from './fixtures.ts'
import { gggtracker, isForumPostItem } from './gggtracker.ts'
import { replayClient } from './test-replay.ts'

const FIXTURE = 'gggtracker/activity.json'

type Stored = { snapshot: { responses: { body: string }[] } }[]

function recordedPage(): {
  activity: { type: string; data: Record<string, unknown> }[]
} {
  const stored = JSON.parse(
    readFileSync(fixturePath(FIXTURE), 'utf8'),
  ) as Stored
  const body = stored[0]?.snapshot.responses[0]?.body
  if (body === undefined) throw new Error('the fixture has no response')
  return JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as never
}

function forumPost(overrides: Record<string, unknown> = {}) {
  return {
    id: 26916602,
    thread_id: 4022086,
    thread_title: '0.5.5h Patch Notes',
    forum_id: 2212,
    forum_name: 'Early Access Patch Notes',
    poster: 'Someone_GGG',
    poster_discriminator: 0,
    time: '2026-11-17T15:23:33-08:00',
    body_html: '<h3>0.5.5h Patch Notes</h3>',
    host: 'www.pathofexile.com',
    ...overrides,
  }
}

function serving(page: unknown, urls: string[] = []) {
  const http: SourceHttp<'gggtracker'> = {
    getCached: (_source, url) => {
      urls.push(url)
      const response: CachedResponse = {
        statusCode: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(page)),
        fetchedAt: new Date(0),
        cache: 'bypass',
      }
      return Promise.resolve(response)
    },
    request: () => Promise.reject(new Error('no POST expected')),
  }
  return http
}

async function schemaFailure(page: unknown): Promise<SourceSchemaError> {
  const error = await fetchSource(serving(page), gggtracker, 'activity', {})
    .then(() => undefined)
    .catch((caught: unknown) => caught)
  if (!(error instanceof SourceSchemaError)) {
    throw new Error(`expected a SourceSchemaError, got ${String(error)}`)
  }
  return error
}

describe('gggtracker recorded page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('the recorded activity page parses through the contract', async () => {
    const { http, close } = await replayClient(FIXTURE, {
      adapters: [gggtracker],
    })
    try {
      const { data, body } = await fetchSource(http, gggtracker, 'activity', {})
      expect(data.activity).toHaveLength(50)
      expect(typeof data.next).toBe('string')
      expect(data.activity.filter(isForumPostItem).length).toBeGreaterThan(0)
      expect(body.length).toBeGreaterThan(0)
    } finally {
      await close()
    }
  })

  test('the recorded page holds no GGG text', () => {
    const { activity } = recordedPage()
    const posts = activity.filter(item => item.type === 'forum_post')
    expect(posts.length).toBeGreaterThan(0)
    for (const { data } of posts) {
      expect(data.body_html).toBe(
        activityStandIn(String(data.thread_title), String(data.id)),
      )
    }
    for (const { data } of activity.filter(
      item => item.type !== 'forum_post',
    )) {
      expect(Object.keys(data)).toEqual(['id'])
    }
  })
})

describe('scrubActivityBodies', () => {
  test('replaces each post body, keeps every other field and keeps only the id of other items', () => {
    const post = forumPost({
      thread_title: 'A <b> & "c"',
      body_html: '<p>real GGG text</p>',
    })
    const page = {
      activity: [
        { type: 'forum_post', data: post },
        {
          type: 'reddit_comment',
          data: { id: 'r1', body: 'real reddit text', author: 'someone' },
        },
        { type: 'something_new', data: [1, 2] },
      ],
      next: 'AGsPZg0AAZqlkg',
    }
    const scrubbed = JSON.parse(
      scrubActivityBodies(Buffer.from(JSON.stringify(page))).toString('utf8'),
    ) as typeof page
    expect(scrubbed).toEqual({
      activity: [
        {
          type: 'forum_post',
          data: {
            ...post,
            body_html: `<h3>A &lt;b&gt; &amp; "c"</h3><br/>Synthetic body for post ${String(post.id)}.`,
          },
        },
        { type: 'reddit_comment', data: { id: 'r1' } },
        { type: 'something_new', data: {} },
      ],
      next: 'AGsPZg0AAZqlkg',
    })
  })
})

describe('gggtracker activity', () => {
  test('G2: reddit items parse and are kept as { type, data }', async () => {
    const reddit = { type: 'reddit_comment', data: { id: 'x', body: 'hi' } }
    const post = { type: 'reddit_post', data: { id: 'y' } }
    const { data } = await fetchSource(
      serving({ activity: [reddit, post], next: 'AGsPZg0AAZqlkg' }),
      gggtracker,
      'activity',
      {},
    )
    expect(data.activity).toEqual([reddit, post])
    expect(data.activity.some(isForumPostItem)).toBe(false)
  })

  test('G3: an item of a new type parses', async () => {
    const { data } = await fetchSource(
      serving({ activity: [{ type: 'something_new', data: [1] }] }),
      gggtracker,
      'activity',
      {},
    )
    expect(data.activity).toEqual([{ type: 'something_new', data: [1] }])
  })

  test('a forum_post parses into its typed fields', async () => {
    const { data } = await fetchSource(
      serving({ activity: [{ type: 'forum_post', data: forumPost() }] }),
      gggtracker,
      'activity',
      {},
    )
    const [item] = data.activity
    if (item === undefined || !isForumPostItem(item)) {
      throw new Error('expected a forum post')
    }
    expect(item.data).toEqual({
      id: 26916602,
      thread_id: 4022086,
      thread_title: '0.5.5h Patch Notes',
      forum_id: 2212,
      forum_name: 'Early Access Patch Notes',
      poster: 'Someone_GGG',
      time: '2026-11-17T15:23:33-08:00',
      body_html: '<h3>0.5.5h Patch Notes</h3>',
      host: 'www.pathofexile.com',
    })
  })

  test('a forum_post missing thread_id fails the schema naming gggtracker', async () => {
    const page = {
      activity: [
        { type: 'reddit_comment', data: {} },
        { type: 'forum_post', data: forumPost({ thread_id: undefined }) },
      ],
    }
    const error = await schemaFailure(page)
    expect(error).toMatchObject({ source: 'gggtracker', endpoint: 'activity' })
    expect(error.issues.map(issue => issue.path)).toEqual([
      ['activity', 1, 'data', 'thread_id'],
    ])
  })

  test('G5: a forum_post with id as a string fails the schema', async () => {
    const error = await schemaFailure({
      activity: [{ type: 'forum_post', data: forumPost({ id: '26916602' }) }],
    })
    expect(error.issues.map(issue => issue.path)).toEqual([
      ['activity', 0, 'data', 'id'],
    ])
  })

  test('G6: a time without an offset fails the schema', async () => {
    const error = await schemaFailure({
      activity: [
        {
          type: 'forum_post',
          data: forumPost({ time: '2026-11-17T15:23:33' }),
        },
      ],
    })
    expect(error.issues.map(issue => issue.path)).toEqual([
      ['activity', 0, 'data', 'time'],
    ])
  })

  test.each([
    ['missing', {}],
    ['null', { next: null }],
  ])('G7: a last page with next %s parses', async (_name, next) => {
    const { data } = await fetchSource(
      serving({ activity: [], ...next }),
      gggtracker,
      'activity',
      {},
    )
    expect(data.next ?? undefined).toBeUndefined()
  })

  test.each([
    ['empty', ''],
    ['with a dot', '../x'],
    ['over 200 characters', 'a'.repeat(201)],
  ])(
    'a page whose next cursor is %s fails the schema naming gggtracker',
    async (_name, next) => {
      const error = await schemaFailure({ activity: [], next })
      expect(error.source).toBe('gggtracker')
      expect(error.message).toContain('next')
    },
  )

  test('the adapter is never cached and asks at most once every 2 s', () => {
    expect(gggtracker.cacheTtlMs).toBe(0)
    expect(gggtracker.rateLimit).toEqual({
      rules: [{ hits: 1, periodS: 2, restrictS: 0 }],
    })
  })

  test('G8: a next param of ../x is refused before a request', async () => {
    const urls: string[] = []
    await expect(
      fetchSource(serving({ activity: [] }, urls), gggtracker, 'activity', {
        next: '../x',
      }),
    ).rejects.toBeInstanceOf(ZodError)
    expect(urls).toEqual([])
  })

  test('the cursor goes in the next query parameter', async () => {
    const urls: string[] = []
    await fetchSource(serving({ activity: [] }, urls), gggtracker, 'activity', {
      next: 'AGsPZg0AAZqlkg',
    })
    await fetchSource(
      serving({ activity: [] }, urls),
      gggtracker,
      'activity',
      {},
    )
    expect(urls).toEqual([
      'https://gggtracker.com/activity.json?next=AGsPZg0AAZqlkg',
      'https://gggtracker.com/activity.json',
    ])
  })
})

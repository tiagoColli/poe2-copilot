import { describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import {
  deleteMissingDocs,
  docContentHash,
  DocStoreError,
  normaliseLanguage,
  upsertDoc,
  type DocInput,
} from './docs.ts'

const untouchable = new Proxy<Db>({} as never, {
  get(_target, property) {
    throw new Error(`database touched: ${String(property)}`)
  },
})

const base: DocInput = {
  kind: 'note',
  source: 'kb',
  sourceKey: 'a.md',
  title: 'Item text format',
  url: 'https://example.com/a',
  author: 'tiago',
  language: 'en',
  gameVersion: '0.5.5',
  publishedAt: new Date('2026-12-01T00:00:00Z'),
  fetchedAt: new Date('2026-12-06T00:00:00Z'),
  status: 'unreviewed',
  body: '# A\n\nText.\n',
  summary: 'Short.',
  meta: { tags: ['items'], path: { dir: 'notes', file: 'a.md' } },
}

describe('normaliseLanguage', () => {
  test.each([
    ['en', 'en'],
    ['pt-BR', 'pt'],
    ['EN_us', 'en'],
    [null, null],
    [undefined, null],
    ['', null],
    ['  ', null],
    ['fil', 'fil'],
  ])('reads %j as %j', (input, expected) => {
    expect(normaliseLanguage(input)).toBe(expected)
  })

  test.each(['English', 'x-klingon', 'e', 'pt.BR'])('refuses %j', input => {
    expect(() => normaliseLanguage(input)).toThrow(DocStoreError)
  })
})

describe('docContentHash', () => {
  const changes: [string, Partial<DocInput>][] = [
    ['kind', { kind: 'patch_note' }],
    ['title', { title: 'Other title' }],
    ['url', { url: 'https://example.com/b' }],
    ['author', { author: 'someone' }],
    ['language', { language: 'pt' }],
    ['gameVersion', { gameVersion: '1.0.0' }],
    ['publishedAt', { publishedAt: new Date('2026-12-02T00:00:00Z') }],
    ['body', { body: '# A\n\nOther text.\n' }],
    ['summary', { summary: 'Longer.' }],
    ['meta', { meta: { tags: ['items', 'mods'] } }],
  ]

  test('docContentHash changes when a Date inside meta changes', () => {
    const hashAt = (iso: string) =>
      docContentHash({ ...base, meta: { reviewedAt: new Date(iso) } })
    expect(hashAt('2026-12-01T00:00:00Z')).not.toBe(
      hashAt('2026-12-02T00:00:00Z'),
    )
  })

  test.each(changes)('docContentHash changes when %s changes', (_, change) => {
    expect(docContentHash({ ...base, ...change })).not.toBe(
      docContentHash(base),
    )
  })

  test.each([
    ['url', { url: null }],
    ['body', { body: undefined }],
    ['meta', { meta: {} }],
  ] as [string, Partial<DocInput>][])(
    'docContentHash changes when %s is cleared',
    (_, change) => {
      expect(docContentHash({ ...base, ...change })).not.toBe(
        docContentHash(base),
      )
    },
  )

  test('docContentHash ignores meta key order, fetchedAt, status, source and sourceKey', () => {
    const same: Partial<DocInput>[] = [
      { meta: { path: { file: 'a.md', dir: 'notes' }, tags: ['items'] } },
      { fetchedAt: new Date('2027-01-01T00:00:00Z') },
      { status: 'reviewed' },
      { source: 'other' },
      { sourceKey: 'b.md' },
      { language: 'EN-us' },
    ]
    for (const change of same) {
      expect(docContentHash({ ...base, ...change })).toBe(docContentHash(base))
    }
  })

  test('a missing field and null hash the same', () => {
    const withoutUrl: DocInput = { ...base }
    delete withoutUrl.url
    expect(docContentHash(withoutUrl)).toBe(
      docContentHash({ ...base, url: null }),
    )
  })
})

describe('checks before the database', () => {
  test('deleteMissingDocs refuses an empty key list before touching the database', async () => {
    await expect(deleteMissingDocs(untouchable, 'kb', [])).rejects.toThrow(
      DocStoreError,
    )
  })

  test('upsertDoc refuses a malformed language before touching the database', async () => {
    await expect(
      upsertDoc(untouchable, { ...base, language: 'English' }),
    ).rejects.toThrow(DocStoreError)
  })
})

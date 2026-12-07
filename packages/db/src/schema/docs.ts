import { sql } from 'drizzle-orm'
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  columnRef,
  id,
  searchVector,
  timestamps,
  tsvector,
} from '../columns.ts'
import { gameVersions } from './game-versions.ts'

export const docKinds = ['patch_note', 'note', 'video', 'guide_link'] as const
export const docStatuses = ['unreviewed', 'reviewed', 'stale'] as const

export type DocKind = (typeof docKinds)[number]
export type DocStatus = (typeof docStatuses)[number]

function oneOf(values: readonly string[]) {
  return sql.raw(values.map(value => `'${value}'`).join(', '))
}

export const docs = pgTable(
  'docs',
  {
    id: id(),
    kind: text({ enum: docKinds }).notNull(),
    source: text().notNull(),
    sourceKey: text().notNull(),
    title: text().notNull(),
    url: text(),
    author: text(),
    language: text(),
    gameVersionId: uuid().references(() => gameVersions.id, {
      onDelete: 'restrict',
    }),
    publishedAt: timestamp({ withTimezone: true }),
    fetchedAt: timestamp({ withTimezone: true }).notNull(),
    status: text({ enum: docStatuses }).notNull().default('unreviewed'),
    body: text(),
    summary: text(),
    meta: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    contentHash: text().notNull(),
    search: tsvector()
      .notNull()
      .generatedAlwaysAs(() =>
        searchVector(columnRef('language'), [
          { sql: columnRef('title'), weight: 'A' },
          { sql: sql`coalesce(${columnRef('summary')}, '')`, weight: 'B' },
        ]),
      ),
    ...timestamps,
  },
  t => [
    unique().on(t.source, t.sourceKey),
    index().using('gin', t.search),
    index().on(t.gameVersionId),
    check('docs_kind_check', sql`${t.kind} in (${oneOf(docKinds)})`),
    check('docs_status_check', sql`${t.status} in (${oneOf(docStatuses)})`),
    check('docs_language_check', sql`${t.language} ~ '^[a-z]{2,3}$'`),
    check(
      'docs_guide_link_no_text',
      sql`${t.kind} <> 'guide_link' or (${t.body} is null and ${t.summary} is null)`,
    ),
    check('docs_video_no_body', sql`${t.kind} <> 'video' or ${t.body} is null`),
  ],
)

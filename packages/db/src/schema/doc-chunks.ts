import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  pgTable,
  text,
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
import { docs } from './docs.ts'

export const docChunks = pgTable(
  'doc_chunks',
  {
    id: id(),
    docId: uuid()
      .notNull()
      .references(() => docs.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    headingPath: text().notNull(),
    text: text().notNull(),
    language: text(),
    search: tsvector()
      .notNull()
      .generatedAlwaysAs(() =>
        searchVector(columnRef('language'), [
          { sql: columnRef('heading_path'), weight: 'A' },
          { sql: columnRef('text'), weight: 'B' },
        ]),
      ),
    ...timestamps,
  },
  t => [
    unique().on(t.docId, t.ordinal),
    index().using('gin', t.search),
    check('doc_chunks_language_check', sql`${t.language} ~ '^[a-z]{2,3}$'`),
  ],
)

import { index, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { docChunks } from './doc-chunks.ts'

export const docMentions = pgTable(
  'doc_mentions',
  {
    id: id(),
    chunkId: uuid()
      .notNull()
      .references(() => docChunks.id, { onDelete: 'cascade' }),
    refTable: text().notNull(),
    refKey: text().notNull(),
    ...timestamps,
  },
  t => [
    unique().on(t.chunkId, t.refTable, t.refKey),
    index().on(t.refTable, t.refKey),
  ],
)

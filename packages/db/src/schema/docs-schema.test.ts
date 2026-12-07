import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import { docChunks, docMentions, docs } from './index.ts'

async function ddl(table: Parameters<typeof createTableSql>[0]) {
  return (await createTableSql(table)).join('\n')
}

const config =
  "case \"language\" when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end"

describe('docs', () => {
  test('docs has kind, source, source_key, title, url, author, language, game_version_id, published_at, fetched_at, status, body, summary, meta, content_hash and search', async () => {
    const sql = await ddl(docs)
    for (const column of [
      '"kind" text NOT NULL',
      '"source" text NOT NULL',
      '"source_key" text NOT NULL',
      '"title" text NOT NULL',
      '"url" text,',
      '"author" text,',
      '"language" text,',
      '"game_version_id" uuid,',
      '"published_at" timestamp with time zone,',
      '"fetched_at" timestamp with time zone NOT NULL',
      `"status" text DEFAULT 'unreviewed' NOT NULL`,
      '"body" text,',
      '"summary" text,',
      `"meta" jsonb DEFAULT '{}'::jsonb NOT NULL`,
      '"content_hash" text NOT NULL',
    ]) {
      expect(sql).toContain(column)
    }
    expect(sql).toMatch(/"search" "tsvector" GENERATED ALWAYS AS .* STORED/)
  })

  test('docs is unique on (source, source_key) and checks kind and status against their lists', async () => {
    const sql = await ddl(docs)
    expect(sql).toMatch(/CONSTRAINT "[^"]+" UNIQUE\("source","source_key"\)/)
    expect(sql).toContain(
      `CONSTRAINT "docs_kind_check" CHECK ("docs"."kind" in ('patch_note', 'note', 'video', 'guide_link'))`,
    )
    expect(sql).toContain(
      `CONSTRAINT "docs_status_check" CHECK ("docs"."status" in ('unreviewed', 'reviewed', 'stale'))`,
    )
    expect(sql).toContain(
      `CONSTRAINT "docs_language_check" CHECK ("docs"."language" ~ '^[a-z]{2,3}$')`,
    )
  })

  test('docs refuses text on a guide link and a body on a video', async () => {
    const sql = await ddl(docs)
    expect(sql).toContain(
      `CONSTRAINT "docs_guide_link_no_text" CHECK ("docs"."kind" <> 'guide_link' or ("docs"."body" is null and "docs"."summary" is null))`,
    )
    expect(sql).toContain(
      `CONSTRAINT "docs_video_no_body" CHECK ("docs"."kind" <> 'video' or "docs"."body" is null)`,
    )
  })

  test('docs.game_version_id references game_versions on delete restrict and is indexed', async () => {
    const sql = await ddl(docs)
    expect(sql).toMatch(
      /FOREIGN KEY \("game_version_id"\) REFERENCES "public"\."game_versions"\("id"\) ON DELETE restrict/,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "docs" USING btree \("game_version_id"\)/,
    )
  })
})

describe('full-text columns', () => {
  test('docs.search and doc_chunks.search are generated from language with english, portuguese and simple, with GIN indexes', async () => {
    const docsSql = await ddl(docs)
    expect(docsSql).toContain(
      `GENERATED ALWAYS AS (setweight(to_tsvector(${config}, "title"), 'A') || setweight(to_tsvector(${config}, coalesce("summary", '')), 'B')) STORED`,
    )
    expect(docsSql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "docs" USING gin \("search"\)/,
    )
    const chunksSql = await ddl(docChunks)
    expect(chunksSql).toContain(
      `GENERATED ALWAYS AS (setweight(to_tsvector(${config}, "heading_path"), 'A') || setweight(to_tsvector(${config}, "text"), 'B')) STORED`,
    )
    expect(chunksSql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "doc_chunks" USING gin \("search"\)/,
    )
  })
})

describe('doc_chunks and doc_mentions', () => {
  test('doc_chunks has doc_id (cascade), ordinal, heading_path, text, language and search, unique (doc_id, ordinal)', async () => {
    const sql = await ddl(docChunks)
    for (const column of [
      '"doc_id" uuid NOT NULL',
      '"ordinal" integer NOT NULL',
      '"heading_path" text NOT NULL',
      '"text" text NOT NULL',
      '"language" text,',
    ]) {
      expect(sql).toContain(column)
    }
    expect(sql).toMatch(/UNIQUE\("doc_id","ordinal"\)/)
    expect(sql).toContain(
      `CONSTRAINT "doc_chunks_language_check" CHECK ("doc_chunks"."language" ~ '^[a-z]{2,3}$')`,
    )
    expect(sql).toMatch(
      /FOREIGN KEY \("doc_id"\) REFERENCES "public"\."docs"\("id"\) ON DELETE cascade/,
    )
  })

  test('doc_mentions has chunk_id (cascade), ref_table, ref_key, unique on all three, indexed on (ref_table, ref_key)', async () => {
    const sql = await ddl(docMentions)
    for (const column of [
      '"chunk_id" uuid NOT NULL',
      '"ref_table" text NOT NULL',
      '"ref_key" text NOT NULL',
    ]) {
      expect(sql).toContain(column)
    }
    expect(sql).toMatch(/UNIQUE\("chunk_id","ref_table","ref_key"\)/)
    expect(sql).toMatch(
      /FOREIGN KEY \("chunk_id"\) REFERENCES "public"\."doc_chunks"\("id"\) ON DELETE cascade/,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "doc_mentions" USING btree \("ref_table","ref_key"\)/,
    )
  })
})

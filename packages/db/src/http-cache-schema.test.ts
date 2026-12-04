import { describe, expect, test } from 'vitest'
import { httpCache } from './schema/index.ts'
import { createTableSql } from './test-fixture.ts'

describe('http_cache schema', () => {
  test('generated SQL creates http_cache with a unique (source, method, url) index and a bytea body', async () => {
    const statements = await createTableSql(httpCache)
    const sql = statements.join('\n')
    expect(statements[0]).toMatch(/^CREATE TABLE "http_cache" \(/)
    expect(sql).toContain('"body" "bytea" NOT NULL')
    expect(sql).toContain('"headers" jsonb NOT NULL')
    expect(sql).toContain('"etag" text,')
    expect(sql).toContain('"last_modified" text,')
    for (const column of ['fetched_at', 'stale_at', 'delete_at']) {
      expect(sql).toContain(`"${column}" timestamp with time zone NOT NULL`)
    }
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "[a-z_]+" ON "http_cache" USING btree \("source","method","url"\)/,
    )
    expect(sql).toMatch(
      /CREATE INDEX "[a-z_]+" ON "http_cache" USING btree \("delete_at"\)/,
    )
  })
})

import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import { memoryReviews } from './index.ts'

async function ddl() {
  return (await createTableSql(memoryReviews)).join('\n')
}

describe('memory_reviews', () => {
  test('holds one review per conversation and covered_until, with status, attempts, changes and told time', async () => {
    const sql = await ddl()
    expect(sql).toContain('UNIQUE("conversation_id","covered_until")')
    expect(sql).toContain('"covered_until" timestamp with time zone NOT NULL')
    expect(sql).toContain('"status" text DEFAULT \'retry\' NOT NULL')
    expect(sql).toContain('"attempts" integer DEFAULT 0 NOT NULL')
    expect(sql).toContain('"changes" jsonb DEFAULT \'[]\'::jsonb NOT NULL')
    expect(sql).toContain('"told_at" timestamp with time zone,')
    expect(sql).toContain('"reviewed_at" timestamp with time zone,')
    expect(sql).toContain("in ('retry', 'done', 'failed')")
  })

  test('goes with the user and with the conversation', async () => {
    const sql = await ddl()
    expect(sql).toContain(
      'FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade',
    )
    expect(sql).toContain(
      'FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade',
    )
  })
})

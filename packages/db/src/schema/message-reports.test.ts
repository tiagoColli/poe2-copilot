import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import { CASE_ID_PATTERN, messageReports } from './index.ts'

async function ddl() {
  return (await createTableSql(messageReports)).join('\n')
}

describe('message_reports', () => {
  test('holds one report per user and message with a copy, a comment and an eval mark', async () => {
    const sql = await ddl()
    expect(sql).toContain('UNIQUE("user_id","message_id")')
    expect(sql).toContain('"conversation_id" uuid NOT NULL')
    expect(sql).toContain('"message_id" uuid NOT NULL')
    expect(sql).toContain('"comment" text,')
    expect(sql).toContain('"snapshot" jsonb NOT NULL')
    expect(sql).toContain('"eval_case_id" text,')
    expect(sql).toContain('"eval_marked_at" timestamp with time zone,')
    expect(sql).toContain(
      'jsonb_typeof("message_reports"."snapshot") = \'object\'',
    )
  })

  test('goes with the user and with nothing else', async () => {
    const sql = await ddl()
    expect(sql).toContain(
      'FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade',
    )
    expect(sql.match(/FOREIGN KEY/g)).toHaveLength(1)
  })

  test('checks the eval case id with the same pattern the command uses', async () => {
    const sql = await ddl()
    expect(sql).toContain('message_reports_eval_case_id_check')
    expect(sql).toContain(CASE_ID_PATTERN.source)
  })

  test('the pattern accepts the eval case id shapes and refuses the rest', () => {
    for (const ok of ['kb-q1', 'e1-05:q1', 'report:abc', 'a'.repeat(64)]) {
      expect(CASE_ID_PATTERN.test(ok), ok).toBe(true)
    }
    for (const bad of ['KB-q1', 'has space', 'a'.repeat(65), '', '-x', ':x']) {
      expect(CASE_ID_PATTERN.test(bad), bad).toBe(false)
    }
  })

  test('has an index on created_at', async () => {
    expect(await ddl()).toMatch(/CREATE INDEX[^;]*("created_at")/)
  })
})

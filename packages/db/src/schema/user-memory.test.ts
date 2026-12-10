import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import { userMemory } from './index.ts'

async function ddl() {
  return (await createTableSql(userMemory)).join('\n')
}

function fk(column: string, table: string, rule: string) {
  return `FOREIGN KEY ("${column}") REFERENCES "public"."${table}"("id") ON DELETE ${rule}`
}

describe('user_memory', () => {
  test('has the user, text, conversation, league and creation columns', async () => {
    const sql = await ddl()
    expect(sql).toContain('"user_id" uuid NOT NULL')
    expect(sql).toContain('"text" text NOT NULL')
    expect(sql).toContain('"conversation_id" uuid,')
    expect(sql).toContain('"league_id" uuid,')
    expect(sql).toContain('"created_at" timestamp with time zone')
  })

  test('limits the text to 1 to 200 characters', async () => {
    expect(await ddl()).toMatch(
      /CHECK \(char_length\("user_memory"\."text"\) between 1 and 200\)/,
    )
  })

  test('keeps one row per user and text', async () => {
    expect(await ddl()).toContain('UNIQUE("user_id","text")')
  })

  test('goes with the user; the conversation and the league only clear their reference', async () => {
    const sql = await ddl()
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('conversation_id', 'conversations', 'set null'))
    expect(sql).toContain(fk('league_id', 'leagues', 'set null'))
  })
})

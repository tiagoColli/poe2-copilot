import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import {
  conversations,
  conversationSummaries,
  messageFeedback,
  messages,
  modelCalls,
  pastedItems,
  toolCalls,
} from './index.ts'

async function ddl(table: Parameters<typeof createTableSql>[0]) {
  return (await createTableSql(table)).join('\n')
}

function fk(column: string, table: string, rule: string) {
  return `FOREIGN KEY ("${column}") REFERENCES "public"."${table}"("id") ON DELETE ${rule}`
}

describe('the five tables have the columns the ticket lists', () => {
  test('conversations', async () => {
    const sql = await ddl(conversations)
    for (const column of [
      'user_id',
      'title',
      'title_set_by_user',
      'current_message_id',
      'created_at',
      'updated_at',
    ]) {
      expect(sql).toContain(`"${column}"`)
    }
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain('"title_set_by_user" boolean DEFAULT false NOT NULL')
  })

  test('conversations stores the compaction summary and its boundary', async () => {
    const sql = await ddl(conversations)
    expect(sql).toContain('"compaction_summary" text,')
    expect(sql).toContain('"compacted_through_message_id" uuid,')
    expect(sql).toContain('"compacted_at" timestamp with time zone,')
    expect(sql).toContain(
      fk('compacted_through_message_id', 'messages', 'set null'),
    )
  })

  test('conversations is marked archived by a nullable timestamp', async () => {
    expect(await ddl(conversations)).toContain(
      '"archived_at" timestamp with time zone,',
    )
  })

  test('messages', async () => {
    const sql = await ddl(messages)
    for (const column of [
      'user_id',
      'conversation_id',
      'parent_id',
      'role',
      'parts',
      'status',
      'model',
      'client_id',
    ]) {
      expect(sql).toContain(`"${column}"`)
    }
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('conversation_id', 'conversations', 'cascade'))
    expect(sql).toContain(fk('parent_id', 'messages', 'no action'))
    expect(sql).toContain('UNIQUE("conversation_id","client_id")')
  })

  test('tool_calls', async () => {
    const sql = await ddl(toolCalls)
    for (const column of [
      'tool_call_id',
      'name',
      'arguments',
      'result',
      'status',
      'duration_ms',
      'origins',
    ]) {
      expect(sql).toContain(`"${column}"`)
    }
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('message_id', 'messages', 'cascade'))
    expect(sql).toContain('UNIQUE("message_id","tool_call_id")')
  })

  test('model_calls keeps its rows when the user, conversation or message goes', async () => {
    const sql = await ddl(modelCalls)
    for (const column of [
      'purpose',
      'model',
      'provider',
      'input_tokens',
      'output_tokens',
      'cached_tokens',
      'cost',
      'generation_id',
      'ended',
    ]) {
      expect(sql).toContain(`"${column}"`)
    }
    expect(sql).toContain('"cost" numeric(14, 8)')
    for (const [column, table] of [
      ['user_id', 'users'],
      ['conversation_id', 'conversations'],
      ['message_id', 'messages'],
    ] as const) {
      expect(sql).toContain(fk(column, table, 'set null'))
      expect(sql).not.toContain(`"${column}" uuid NOT NULL`)
    }
  })

  test('message_feedback is one rating per user and message', async () => {
    const sql = await ddl(messageFeedback)
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('message_id', 'messages', 'cascade'))
    expect(sql).toContain('UNIQUE("user_id","message_id")')
  })
})

describe('checks', () => {
  test('messages.status accepts the five statuses and refuses done', async () => {
    const sql = await ddl(messages)
    expect(sql).toContain(
      `"messages"."status" in ('streaming', 'complete', 'stopped', 'error', 'interrupted')`,
    )
    expect(sql).not.toContain("'done'")
  })

  test('messages.role is user or assistant', async () => {
    expect(await ddl(messages)).toContain(
      `"messages"."role" in ('user', 'assistant')`,
    )
  })

  test('parts and origins must be JSON arrays', async () => {
    expect(await ddl(messages)).toContain(
      `jsonb_typeof("messages"."parts") = 'array'`,
    )
    expect(await ddl(toolCalls)).toContain(
      `jsonb_typeof("tool_calls"."origins") = 'array'`,
    )
  })

  test('tool call status has four values', async () => {
    expect(await ddl(toolCalls)).toContain(
      `"tool_calls"."status" in ('running', 'ok', 'error', 'interrupted')`,
    )
  })

  test('model call purpose and end, and the rating, are checked', async () => {
    const calls = await ddl(modelCalls)
    expect(calls).toContain(
      `"model_calls"."purpose" in ('chat', 'title', 'summary', 'memory')`,
    )
    expect(calls).toContain('model_calls_ended_check')
    expect(await ddl(messageFeedback)).toContain(
      `"message_feedback"."rating" in ('up', 'down')`,
    )
  })
})

describe('pasted_items', () => {
  test('belongs to a user and a conversation and goes with them', async () => {
    const sql = await ddl(pastedItems)
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('conversation_id', 'conversations', 'cascade'))
    for (const column of [
      'user_id',
      'conversation_id',
      'original_text',
      'parsed',
    ]) {
      expect(sql).toMatch(new RegExp(`"${column}" [a-z]+ NOT NULL`))
    }
  })
})

describe('conversation_summaries', () => {
  test('holds one summary per conversation and goes with the conversation and the user', async () => {
    const sql = await ddl(conversationSummaries)
    expect(sql).toContain(fk('user_id', 'users', 'cascade'))
    expect(sql).toContain(fk('conversation_id', 'conversations', 'cascade'))
    expect(sql).toContain('UNIQUE("conversation_id")')
    expect(sql).toContain('"summary" text NOT NULL')
    expect(sql).toContain('"covered_until" timestamp with time zone NOT NULL')
  })
})

describe('conversations session context', () => {
  test('is a nullable jsonb column', async () => {
    expect(await ddl(conversations)).toContain('"session_context" jsonb,')
  })
})

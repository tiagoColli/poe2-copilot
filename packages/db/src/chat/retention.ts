import { sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { conversations, conversationSummaries } from '../schema/index.ts'
import { newestMessageSql, summaryEligibleSql } from './summaries.ts'

/**
 * Tables the purge deletes from, in the order it deletes. A row is found by
 * the conversation, or by the message it belongs to.
 */
export const PURGED_CONVERSATION_TABLES = [
  { table: 'message_feedback', by: 'message_id' },
  { table: 'tool_calls', by: 'conversation_id' },
  { table: 'pasted_items', by: 'conversation_id' },
  { table: 'messages', by: 'conversation_id' },
] as const

/** Tables that point at a conversation or a message and are left alone, each with why. */
export const KEPT_CONVERSATION_TABLES = [
  {
    table: 'conversations',
    reason: 'the row and its title stay, marked archived',
  },
  {
    table: 'conversation_summaries',
    reason: 'the summary outlives the messages',
  },
  { table: 'model_calls', reason: 'costs are kept without content' },
  {
    table: 'memory_reviews',
    reason: 'what the memory pass changed is kept until the user goes',
  },
  {
    table: 'message_reports',
    reason: 'report copies outlive the purge',
  },
  {
    table: 'user_memory',
    reason: 'memory is kept until the user deletes it, or the user goes',
  },
] as const

/** Columns of `conversations` the purge clears: they point at, or hold text of, what it deletes. */
export const PURGE_CLEARED_COLUMNS = [
  'current_message_id',
  'compaction_summary',
  'compacted_through_message_id',
  'compacted_at',
  'session_context',
] as const

/** Columns of `conversations` the purge keeps (`archived_at` is set by it). */
export const CONVERSATION_KEPT_COLUMNS = [
  'id',
  'user_id',
  'title',
  'title_set_by_user',
  'archived_at',
  'created_at',
  'updated_at',
] as const

export type PurgeCandidate = {
  conversationId: string
  /** The conversation could get a summary (it has an answer that completed). */
  eligible: boolean
  /** A summary covers its newest message. */
  summaryCurrent: boolean
  /** Its newest message is older than the limit plus the grace period. */
  pastGrace: boolean
}

/**
 * Conversations whose newest message, of any version and not only of the
 * current path, is strictly older than `before`, and that are not archived yet.
 * The summary is compared in SQL against the stored `covered_until`.
 */
export async function findPurgeableConversations(
  db: Db,
  { before, graceBefore }: { before: Date; graceBefore: Date },
): Promise<PurgeCandidate[]> {
  const newest = newestMessageSql(conversations.id)
  const result = await db.execute<PurgeCandidate>(sql`
    select ${conversations.id} as "conversationId",
           ${summaryEligibleSql(conversations.id)} as "eligible",
           coalesce(${conversationSummaries.coveredUntil} >= ${newest}, false) as "summaryCurrent",
           ${newest} < ${graceBefore.toISOString()}::timestamptz as "pastGrace"
    from ${conversations}
    left join ${conversationSummaries}
      on ${conversationSummaries.conversationId} = ${conversations.id}
    where ${conversations.archivedAt} is null
      and ${newest} < ${before.toISOString()}::timestamptz
    order by ${newest} asc, ${conversations.id} asc
  `)
  return result.rows
}

export type PurgeResult = {
  /** Conversations emptied and archived. */
  purged: string[]
  /** Conversations left alone: they got a message after they were selected, or were archived meanwhile. */
  skipped: string[]
  /** Rows deleted, by table. */
  deleted: Record<string, number>
}

function idList(ids: readonly string[]) {
  return sql.join(
    ids.map(id => sql`${id}::uuid`),
    sql`, `,
  )
}

/**
 * Empties the given conversations in one transaction: the cleared columns,
 * `archived_at`, then the rows of every purged table. The rows are locked and
 * the age is checked again inside the transaction, so a conversation that got
 * a message after it was selected is skipped. Nothing else is touched.
 */
export async function purgeConversations(
  db: Db,
  ids: readonly string[],
  { before }: { before: Date },
): Promise<PurgeResult> {
  const deleted: Record<string, number> = Object.fromEntries(
    PURGED_CONVERSATION_TABLES.map(entry => [entry.table, 0]),
  )
  if (ids.length === 0) return { purged: [], skipped: [], deleted }

  return db.transaction(async tx => {
    await tx.execute(sql`
      select ${conversations.id} from ${conversations}
      where ${conversations.id} in (${idList(ids)})
        and ${conversations.archivedAt} is null
      for update
    `)
    // A second statement, so its snapshot sees a message committed while the lock was waited for.
    const stillOld = await tx.execute<{ id: string }>(sql`
      select ${conversations.id} as id from ${conversations}
      where ${conversations.id} in (${idList(ids)})
        and ${conversations.archivedAt} is null
        and ${newestMessageSql(conversations.id)} < ${before.toISOString()}::timestamptz
    `)
    const purged = stillOld.rows.map(row => row.id)
    const skipped = ids.filter(id => !purged.includes(id))
    if (purged.length === 0) return { purged, skipped, deleted }

    await tx.execute(sql`
      update ${conversations}
      set ${sql.join(
        [
          ...PURGE_CLEARED_COLUMNS.map(
            column => sql`${sql.identifier(column)} = null`,
          ),
          sql`archived_at = now()`,
        ],
        sql`, `,
      )}
      where ${conversations.id} in (${idList(purged)})
    `)
    for (const { table, by } of PURGED_CONVERSATION_TABLES) {
      const own = sql.identifier(table)
      const result =
        by === 'conversation_id'
          ? await tx.execute(
              sql`delete from ${own} where conversation_id in (${idList(purged)})`,
            )
          : await tx.execute(
              sql`delete from ${own} where message_id in (select id from messages where conversation_id in (${idList(purged)}))`,
            )
      deleted[table] = result.rowCount ?? 0
    }
    return { purged, skipped, deleted }
  })
}

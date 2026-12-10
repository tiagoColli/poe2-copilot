import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Db } from '../client.ts'
import {
  conversations,
  conversationSummaries,
  messages,
} from '../schema/index.ts'

/** A conversation the summary job has to write a summary for. */
export type DueConversation = {
  conversationId: string
  userId: string
  /**
   * The newest message time of any version, as the database wrote it, to the
   * microsecond. Pass it back to `saveConversationSummary` as it is: a `Date`
   * keeps milliseconds only.
   */
  newestAt: string
}

/**
 * True when the conversation could ever get a summary: it has an answer that
 * completed, in any version. A conversation with only failed or stopped answers
 * is not waited for.
 */
export function summaryEligibleSql(conversationId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${messages}
    where ${messages.conversationId} = ${conversationId}
      and ${messages.role} = 'assistant'
      and ${messages.status} = 'complete'
  )`
}

/** The newest message time of a conversation, of any version. */
export function newestMessageSql(conversationId: SQLWrapper): SQL {
  return sql`(select max(${messages.createdAt}) from ${messages} where ${messages.conversationId} = ${conversationId})`
}

/**
 * Conversations that have been quiet for longer than `quietBefore` allows,
 * have no answer still streaming, could get a summary, and have none that
 * covers their newest message. Oldest first, ties by id. `skip` leaves out
 * conversations the caller gave up on, each for the newest message it gave up
 * at, so a newer message makes the conversation due again.
 */
export async function findDueConversations(
  db: Db,
  {
    quietBefore,
    limit,
    skip = [],
  }: {
    quietBefore: Date
    limit: number
    skip?: readonly { conversationId: string; newestAt: string }[]
  },
): Promise<DueConversation[]> {
  const newest = newestMessageSql(conversations.id)
  const result = await db.execute<{
    conversationId: string
    userId: string
    newestAt: string
  }>(sql`
    select ${conversations.id} as "conversationId",
           ${conversations.userId} as "userId",
           (${newest})::text as "newestAt"
    from ${conversations}
    left join ${conversationSummaries}
      on ${conversationSummaries.conversationId} = ${conversations.id}
    where ${newest} < ${quietBefore.toISOString()}::timestamptz
      and ${summaryEligibleSql(conversations.id)}
      and not exists (
        select 1 from ${messages}
        where ${messages.conversationId} = ${conversations.id}
          and ${messages.status} = 'streaming'
      )
      and (${conversationSummaries.coveredUntil} is null
           or ${conversationSummaries.coveredUntil} < ${newest})
      and not exists (
        select 1
        from jsonb_to_recordset(${JSON.stringify(skip)}::jsonb)
          as skipped("conversationId" text, "newestAt" text)
        where skipped."conversationId" = ${conversations.id}::text
          and skipped."newestAt" = (${newest})::text
      )
    order by ${newest} asc, ${conversations.id} asc
    limit ${limit}
  `)
  return result.rows
}

/**
 * Stores a conversation's summary, replacing an older one. `coveredUntil` is
 * the `newestAt` read before the model call. A summary that covers less than
 * the stored one is dropped, so a slow worker cannot overwrite a newer summary.
 * Answers whether a row was written.
 */
export async function saveConversationSummary(
  db: Db,
  input: {
    conversationId: string
    userId: string
    summary: string
    coveredUntil: string
  },
): Promise<boolean> {
  const result = await db.execute(sql`
    insert into ${conversationSummaries}
      (user_id, conversation_id, summary, covered_until)
    select ${conversations.userId}, ${conversations.id}, ${input.summary},
           ${input.coveredUntil}::timestamptz
    from ${conversations}
    where ${conversations.id} = ${input.conversationId}
      and ${conversations.userId} = ${input.userId}
    on conflict (conversation_id) do update
      set summary = excluded.summary,
          covered_until = excluded.covered_until,
          updated_at = now()
      where ${conversationSummaries.coveredUntil} < excluded.covered_until
    returning id
  `)
  return result.rows.length > 0
}

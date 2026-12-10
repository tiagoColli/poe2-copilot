import type { Logger } from '@poe2/core'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { conversations, messages } from '../schema/index.ts'
import { validateParts, type MessagePart } from './parts.ts'

export const MAX_PATH_DEPTH = 10_000

export type StoredMessage = Omit<typeof messages.$inferSelect, 'parts'> & {
  parts: MessagePart[]
}

/** A stored row that no longer matches the parts schema, or a path that does not end. */
export type PathProblem = { messageId: string; reason: string }

export type PathResult = { messages: StoredMessage[]; problems: PathProblem[] }

/**
 * The messages from the first one to the conversation's current one, never a
 * sibling branch. A row whose parts no longer validate is left out and listed
 * in `problems`; the caller must not build a model history from a result
 * that has any.
 */
export async function readPathFor(
  db: Db,
  userId: string,
  conversationId: string,
  logger: Logger | undefined,
): Promise<PathResult> {
  return walkPath(
    db,
    userId,
    conversationId,
    sql`select m.id, m.parent_id, 1 as depth
      from messages m
      join conversations c on c.current_message_id = m.id
      where c.id = ${conversationId}
        and c.user_id = ${userId}
        and m.user_id = ${userId}`,
    logger,
  )
}

/**
 * The messages from the first one to the given one, parents followed, so a
 * message on an older branch reads as its own path. Same result shape as
 * `readPathFor`. A message that is not this user's, or not in that
 * conversation, gives an empty path.
 */
export async function readPathTo(
  db: Db,
  userId: string,
  conversationId: string,
  messageId: string,
  logger: Logger | undefined,
): Promise<PathResult> {
  return walkPath(
    db,
    userId,
    conversationId,
    sql`select m.id, m.parent_id, 1 as depth
      from messages m
      where m.id = ${messageId}
        and m.user_id = ${userId}
        and m.conversation_id = ${conversationId}`,
    logger,
  )
}

async function walkPath(
  db: Db,
  userId: string,
  conversationId: string,
  anchor: SQL,
  logger: Logger | undefined,
): Promise<PathResult> {
  const walked = await db.execute<{ id: string; depth: number }>(sql`
    with recursive path as (
      ${anchor}
      union
      select p.id, p.parent_id, path.depth + 1
      from messages p
      join path on p.id = path.parent_id
      where p.user_id = ${userId}
        and p.conversation_id = ${conversationId}
        and path.depth < ${MAX_PATH_DEPTH}
    )
    select id, depth from path order by depth desc
  `)
  if (walked.rows.length === 0) return { messages: [], problems: [] }

  const ids = walked.rows.map(row => row.id)
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        inArray(messages.id, ids),
      ),
    )
  const byId = new Map(rows.map(row => [row.id, row]))

  const problems: PathProblem[] = []
  const path: StoredMessage[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const row = byId.get(id)
    if (row === undefined) continue
    const checked = await validateParts(row.role, row.parts)
    if (checked.success) {
      path.push({ ...row, parts: checked.parts })
      continue
    }
    problems.push({ messageId: id, reason: checked.message })
    logger?.error(
      { messageId: id, conversationId },
      'a stored message no longer matches the parts schema',
    )
  }

  const first = byId.get(ids[0] ?? '')
  if (first?.parentId != null && walked.rows.length >= MAX_PATH_DEPTH) {
    problems.push({
      messageId: first.id,
      reason: `the path is longer than ${String(MAX_PATH_DEPTH)} messages or loops`,
    })
    logger?.error({ conversationId }, 'a conversation path does not end')
  }
  return { messages: path, problems }
}

export async function conversationOf(
  db: Db,
  userId: string,
  conversationId: string,
) {
  const [row] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.userId, userId),
      ),
    )
  return row
}

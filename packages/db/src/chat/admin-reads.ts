import type { Logger } from '@poe2/core'
import { and, asc, count, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../client.ts'
import {
  conversations,
  conversationSummaries,
  messageReports,
  messages,
  modelCalls,
  toolCalls,
  users,
} from '../schema/index.ts'
import { readPathFor, type PathResult } from './read-path.ts'
import { parseReportCopy, type ReportCopy } from './reports.ts'

export const ADMIN_PAGE_DEFAULT = 50
export const ADMIN_PAGE_MAX = 100

/**
 * Where the next page starts: the time of the last row of this one, as the
 * database prints it (to the microsecond, never through a JS `Date`), and its id.
 */
export type AdminAfter = { at: string; id: string }

export type AdminPage<T> = { items: T[]; next: AdminAfter | null }

const TIME_TEXT =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/

/** Whether a cursor time is one the database prints; anything else is refused before it reaches SQL. */
export function isCursorTime(text: string): boolean {
  return TIME_TEXT.test(text)
}

/** A time as ISO text in UTC, to the microsecond: safe to read back through `Date`. */
const isoText = (column: SQL) =>
  sql`to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function limitOf(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? ADMIN_PAGE_DEFAULT, 1), ADMIN_PAGE_MAX)
}

export type AdminConversationRow = {
  id: string
  userId: string
  userEmail: string | null
  userName: string | null
  title: string | null
  updatedAt: Date
  archived: boolean
  cost: number
  pendingCosts: number
}

type PageRow = Omit<AdminConversationRow, 'updatedAt'> & {
  updatedAt: string
  cursorAt: string
}

/**
 * Conversations of every user, newest activity first, `limit` at a time. The
 * order is `(updated_at, id)` descending, so rows with the same time never
 * repeat or skip across pages.
 */
export async function pageConversations(
  db: Db,
  input: { userId?: string; limit?: number; after?: AdminAfter },
): Promise<AdminPage<AdminConversationRow>> {
  const limit = limitOf(input.limit)
  const { after } = input
  if (after !== undefined && !isCursorTime(after.at)) {
    throw new RangeError('the cursor time is not a timestamp')
  }
  const result = await db.execute<PageRow>(sql`
    select c.id as "id",
           c.user_id as "userId",
           u.email as "userEmail",
           u.name as "userName",
           c.title as "title",
           ${isoText(sql`c.updated_at`)} as "updatedAt",
           c.updated_at::text as "cursorAt",
           (c.archived_at is not null) as "archived",
           coalesce((select sum(m.cost) from ${modelCalls} m where m.conversation_id = c.id), 0)::float8 as "cost",
           (select count(*) from ${modelCalls} m where m.conversation_id = c.id and m.cost is null)::int as "pendingCosts"
    from ${conversations} c
    left join ${users} u on u.id = c.user_id
    where true
      ${input.userId === undefined ? sql`` : sql`and c.user_id = ${input.userId}::uuid`}
      ${
        after === undefined
          ? sql``
          : sql`and (c.updated_at, c.id) < (${after.at}::timestamptz, ${after.id}::uuid)`
      }
    order by c.updated_at desc, c.id desc
    limit ${limit + 1}
  `)
  const rows = result.rows.slice(0, limit)
  const last = rows.at(-1)
  const more = result.rows.length > limit
  return {
    items: rows.map(row => ({
      id: row.id,
      userId: row.userId,
      userEmail: row.userEmail,
      userName: row.userName,
      title: row.title,
      updatedAt: new Date(row.updatedAt),
      archived: row.archived,
      cost: row.cost,
      pendingCosts: row.pendingCosts,
    })),
    next:
      more && last !== undefined ? { at: last.cursorAt, id: last.id } : null,
  }
}

export type AdminConversationDetail = {
  conversation: typeof conversations.$inferSelect
  user: { email: string; name: string } | null
  summary: string | null
  path: PathResult['messages']
  problems: PathResult['problems']
  otherVersions: number
  modelCalls: (typeof modelCalls.$inferSelect)[]
  toolCalls: (typeof toolCalls.$inferSelect)[]
  cost: { total: number; pending: number }
}

/** A conversation with every step: current path, model calls and tool calls in stored order. */
export async function readConversationDetail(
  db: Db,
  id: string,
  logger?: Logger,
): Promise<AdminConversationDetail | undefined> {
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, id))
  if (conversation === undefined) return undefined
  const [user] = await db
    .select({ email: users.email, name: users.name })
    .from(users)
    .where(eq(users.id, conversation.userId))
  const archived = conversation.archivedAt !== null
  const [summary] = archived
    ? await db
        .select({ summary: conversationSummaries.summary })
        .from(conversationSummaries)
        .where(eq(conversationSummaries.conversationId, id))
    : []
  const path: PathResult = archived
    ? { messages: [], problems: [] }
    : await readPathFor(db, conversation.userId, id, logger)
  const [stored] = await db
    .select({ n: count() })
    .from(messages)
    .where(eq(messages.conversationId, id))
  const calls = await db
    .select()
    .from(modelCalls)
    .where(eq(modelCalls.conversationId, id))
    .orderBy(asc(modelCalls.createdAt), asc(modelCalls.id))
  const tools = await db
    .select()
    .from(toolCalls)
    .where(eq(toolCalls.conversationId, id))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.id))
  return {
    conversation,
    user: user ?? null,
    summary: summary?.summary ?? null,
    path: path.messages,
    problems: path.problems,
    otherVersions: Math.max(
      (stored?.n ?? 0) - path.messages.length - path.problems.length,
      0,
    ),
    modelCalls: calls,
    toolCalls: tools,
    cost: {
      total: calls.reduce((sum, call) => sum + (call.cost ?? 0), 0),
      pending: calls.filter(call => call.cost === null).length,
    },
  }
}

export type AdminReportRow = {
  id: string
  userId: string
  userEmail: string | null
  conversationId: string
  messageId: string
  createdAt: Date
  comment: string | null
  evalCaseId: string | null
  evalMarkedAt: Date | null
  damaged: boolean
  copy: ReportCopy | null
}

type ReportListRow = {
  id: string
  userId: string
  userEmail: string | null
  conversationId: string
  messageId: string
  createdAt: string
  cursorAt: string
  comment: string | null
  evalCaseId: string | null
  evalMarkedAt: string | null
  /** `snapshot->>'version'`: all the list reads of the copy. */
  version: string | null
}

type ReportDetailRow = Omit<ReportListRow, 'version'> & { snapshot: unknown }

/** A listed report: the copy is not read, so `damaged` only means "not version 1"; the detail parses it. */
export type AdminReportListRow = Omit<AdminReportRow, 'copy'>

function itemOf(row: Omit<ReportListRow, 'version'>) {
  return {
    id: row.id,
    userId: row.userId,
    userEmail: row.userEmail,
    conversationId: row.conversationId,
    messageId: row.messageId,
    createdAt: new Date(row.createdAt),
    comment: row.comment,
    evalCaseId: row.evalCaseId,
    evalMarkedAt: row.evalMarkedAt === null ? null : new Date(row.evalMarkedAt),
  }
}

function toListRow(row: ReportListRow): AdminReportListRow {
  return { ...itemOf(row), damaged: row.version !== '1' }
}

function toReport(row: ReportDetailRow): AdminReportRow {
  const parsed = parseReportCopy(row.snapshot)
  return {
    ...itemOf(row),
    damaged: !parsed.success,
    copy: parsed.success ? parsed.copy : null,
  }
}

const reportColumns = sql`
  select r.id as "id", r.user_id as "userId", u.email as "userEmail",
         r.conversation_id as "conversationId", r.message_id as "messageId",
         ${isoText(sql`r.created_at`)} as "createdAt", r.created_at::text as "cursorAt",
         r.comment as "comment", r.eval_case_id as "evalCaseId",
         ${isoText(sql`r.eval_marked_at`)} as "evalMarkedAt"`

const reportFrom = sql`
  from ${messageReports} r
  left join ${users} u on u.id = r.user_id`

/** Reports newest first, `limit` at a time, with the same keyset as the conversation list. */
export async function pageReports(
  db: Db,
  input: { limit?: number; after?: AdminAfter },
): Promise<AdminPage<AdminReportListRow>> {
  const limit = limitOf(input.limit)
  const { after } = input
  if (after !== undefined && !isCursorTime(after.at)) {
    throw new RangeError('the cursor time is not a timestamp')
  }
  const result = await db.execute<ReportListRow>(sql`
    ${reportColumns}, r.snapshot->>'version' as "version"
    ${reportFrom}
    where true
      ${
        after === undefined
          ? sql``
          : sql`and (r.created_at, r.id) < (${after.at}::timestamptz, ${after.id}::uuid)`
      }
    order by r.created_at desc, r.id desc
    limit ${limit + 1}
  `)
  const rows = result.rows.slice(0, limit)
  const last = rows.at(-1)
  return {
    items: rows.map(toListRow),
    next:
      result.rows.length > limit && last !== undefined
        ? { at: last.cursorAt, id: last.id }
        : null,
  }
}

export async function readReportById(
  db: Db,
  id: string,
): Promise<AdminReportRow | undefined> {
  const result = await db.execute<ReportDetailRow>(sql`
    ${reportColumns}, r.snapshot as "snapshot"
    ${reportFrom}
    where r.id = ${id}::uuid
  `)
  const [row] = result.rows
  return row === undefined ? undefined : toReport(row)
}

export type AdminUserRow = {
  id: string
  email: string
  name: string
  role: string
  createdAt: Date
}

export async function listAllUsers(db: Db): Promise<AdminUserRow[]> {
  return db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt), asc(users.id))
}

/** The ids of a user's conversations, for stopping their running turns before a delete. */
export async function conversationIdsOf(
  db: Db,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return []
  const rows = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(inArray(conversations.userId, [...userIds])))
  return rows.map(row => row.id)
}

import type { Logger } from '@poe2/core'
import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import { reportCopySchema, type ReportCopy } from '@poe2/shapes'
import { z } from 'zod'
import type { Db } from '../client.ts'
import {
  CASE_ID_PATTERN,
  conversations,
  messageReports,
  messages,
  toolCalls,
} from '../schema/index.ts'
import { validateParts } from './parts.ts'
import { readPathTo, type StoredMessage } from './read-path.ts'
import { scoped } from './scope.ts'

export { CASE_ID_PATTERN }

export { reportCopySchema, type ReportCopy }

export type ParsedCopy =
  { success: true; copy: ReportCopy } | { success: false; reason: string }

/** Reads a stored copy; a copy of another version or a damaged one is an error value, never a raw zod error. */
export function parseReportCopy(value: unknown): ParsedCopy {
  const parsed = reportCopySchema.safeParse(value)
  if (parsed.success) return { success: true, copy: parsed.data }
  const version =
    typeof value === 'object' && value !== null && 'version' in value
      ? String(value.version)
      : 'none'
  return {
    success: false,
    reason: `the copy is not version 1 or is damaged (version ${version})`,
  }
}

type StoredRow = typeof messages.$inferSelect
type ToolCallRow = typeof toolCalls.$inferSelect

export type BuildCopyInput = {
  /** The answer as stored, parts unchecked. */
  answer: StoredRow
  /** The checked messages from the first to the answer; the answer itself is left out of the copy's path. */
  path: readonly StoredMessage[]
  /** Ids of messages on the path that failed validation. */
  pathProblems: readonly string[]
  sessionBlock: string | null
  loadedSkills: readonly string[]
  toolCalls: readonly ToolCallRow[]
}

const copyOf = (row: {
  id: string
  role: 'user' | 'assistant'
  status: string
  model: string | null
  createdAt: Date
}) => ({
  id: row.id,
  role: row.role,
  status: row.status,
  model: row.model,
  createdAt: row.createdAt.toISOString(),
})

/** The copy a report stores. Pure: the caller reads the rows. */
export async function buildReportCopy(
  input: BuildCopyInput,
): Promise<ReportCopy> {
  const checked = await validateParts(input.answer.role, input.answer.parts)
  const rawParts = Array.isArray(input.answer.parts) ? input.answer.parts : []
  return {
    version: 1,
    answer: {
      ...copyOf(input.answer),
      partsValid: checked.success,
      parts: (checked.success
        ? checked.parts
        : rawParts) as ReportCopy['answer']['parts'],
    },
    path: input.path
      .filter(message => message.id !== input.answer.id)
      .map(message => ({
        ...copyOf(message),
        parts: message.parts,
      })),
    pathProblems: input.pathProblems.filter(id => id !== input.answer.id),
    sessionBlock: input.sessionBlock,
    loadedSkills: [...input.loadedSkills],
    toolCalls: input.toolCalls.map(call => ({
      toolCallId: call.toolCallId,
      name: call.name,
      arguments: call.arguments,
      result: call.result,
      status: call.status,
      durationMs: call.durationMs,
      origins: call.origins,
    })),
  }
}

/** The message is a user message: only an answer can be reported. */
export class NotAnAnswerError extends Error {
  override name = 'NotAnAnswerError'
  constructor() {
    super('only an answer can be rated or reported')
  }
}

/** The answer is still being written. */
export class StreamingError extends Error {
  override name = 'StreamingError'
  constructor() {
    super('the answer is still streaming')
  }
}

export type ReportRow = typeof messageReports.$inferSelect

export type CreateReportInput = {
  messageId: string
  /** The conversation the caller says the message is in; a mismatch finds nothing. */
  conversationId: string
  comment?: string | null | undefined
  loadedSkills?: readonly string[] | undefined
}

const blockOf = z.object({ text: z.string() })

/**
 * Reports on the user's answers. Every query carries the user's id; the
 * conversation of a report is read from the message, never taken from the caller.
 */
export function createReportsRepository(
  db: Db,
  userId: string,
  logger: Logger | undefined,
) {
  return {
    /**
     * Stores the copy and the comment of the report on an answer. One report
     * per user and answer: a second call replaces the comment and keeps the
     * first copy. Undefined when the message is not this user's or not in that
     * conversation; throws `NotAnAnswerError` or `StreamingError`.
     */
    async create(
      input: CreateReportInput,
    ): Promise<{ report: ReportRow; created: boolean } | undefined> {
      const comment = input.comment?.trim() ? input.comment.trim() : null
      return db.transaction(async tx => {
        const [answer] = await tx
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.id, input.messageId),
              scoped(messages.userId, userId),
              eq(messages.conversationId, input.conversationId),
            ),
          )
        if (answer === undefined) return undefined
        if (answer.role !== 'assistant') throw new NotAnAnswerError()
        if (answer.status === 'streaming') throw new StreamingError()

        const [existing] = await tx
          .select()
          .from(messageReports)
          .where(
            and(
              eq(messageReports.messageId, answer.id),
              scoped(messageReports.userId, userId),
            ),
          )
        const updated =
          existing === undefined
            ? undefined
            : await replaceComment(tx, existing.id, comment)
        if (updated !== undefined) {
          log(logger, updated, false, comment)
          return { report: updated, created: false }
        }

        const [conversation] = await tx
          .select({ sessionContext: conversations.sessionContext })
          .from(conversations)
          .where(
            and(
              eq(conversations.id, answer.conversationId),
              scoped(conversations.userId, userId),
            ),
          )
        const block = blockOf.safeParse(conversation?.sessionContext)
        const read = await readPathTo(
          tx,
          userId,
          answer.conversationId,
          answer.id,
          logger,
        )
        const calls = await tx
          .select()
          .from(toolCalls)
          .where(
            and(
              eq(toolCalls.messageId, answer.id),
              scoped(toolCalls.userId, userId),
            ),
          )
          .orderBy(toolCalls.createdAt, toolCalls.id)
        const copy = await buildReportCopy({
          answer,
          path: read.messages,
          pathProblems: read.problems.map(problem => problem.messageId),
          sessionBlock: block.success ? block.data.text : null,
          loadedSkills: input.loadedSkills ?? [],
          toolCalls: calls,
        })
        const [row] = await tx
          .insert(messageReports)
          .values({
            userId,
            conversationId: answer.conversationId,
            messageId: answer.id,
            comment,
            snapshot: copy,
          })
          .onConflictDoUpdate({
            target: [messageReports.userId, messageReports.messageId],
            set: { comment, updatedAt: new Date() },
          })
          .returning({
            ...getTableColumns(messageReports),
            inserted: sql<boolean>`(xmax = 0)`,
          })
        if (row === undefined) throw new Error('the insert returned no row')
        const { inserted, ...report } = row
        log(logger, report, inserted, comment)
        return { report, created: inserted }
      })
    },

    /** The ids of the answers of one conversation this user reported. */
    async listForConversation(conversationId: string): Promise<string[]> {
      const rows = await db
        .select({ messageId: messageReports.messageId })
        .from(messageReports)
        .where(
          and(
            eq(messageReports.conversationId, conversationId),
            scoped(messageReports.userId, userId),
          ),
        )
        .orderBy(desc(messageReports.createdAt), desc(messageReports.id))
      return rows.map(row => row.messageId)
    },
  }
}

async function replaceComment(
  tx: Db,
  id: string,
  comment: string | null,
): Promise<ReportRow | undefined> {
  const [row] = await tx
    .update(messageReports)
    .set({ comment, updatedAt: new Date() })
    .where(eq(messageReports.id, id))
    .returning()
  return row
}

function log(
  logger: Logger | undefined,
  report: ReportRow,
  created: boolean,
  comment: string | null,
): void {
  logger?.info(
    {
      reportId: report.id,
      messageId: report.messageId,
      conversationId: report.conversationId,
      created,
      copyBytes: Buffer.byteLength(JSON.stringify(report.snapshot)),
      hasComment: comment !== null,
    },
    'report saved',
  )
}

export type ReportsRepository = ReturnType<typeof createReportsRepository>

export type MarkResult = { found: false } | { found: true; report: ReportRow }

/**
 * Sets or, with `null`, clears the eval case a report was turned into. Only
 * the mark and its time change; the report's own `updated_at` stays. Hand-run
 * through the script: it belongs to no user's session.
 */
export async function markReportEvalCase(
  db: Db,
  reportId: string,
  caseId: string | null,
  logger?: Logger,
): Promise<MarkResult> {
  if (caseId !== null && !CASE_ID_PATTERN.test(caseId)) {
    throw new RangeError('the eval case id has the wrong shape')
  }
  if (!z.uuid().safeParse(reportId).success) return { found: false }
  const [report] = await db
    .update(messageReports)
    .set({
      evalCaseId: caseId,
      evalMarkedAt: caseId === null ? null : new Date(),
      updatedAt: sql`${messageReports.updatedAt}`,
    })
    .where(eq(messageReports.id, reportId))
    .returning()
  if (report === undefined) return { found: false }
  logger?.info(
    { reportId, messageId: report.messageId, evalCaseId: caseId },
    caseId === null ? 'report eval mark cleared' : 'report marked as eval case',
  )
  return { found: true, report }
}

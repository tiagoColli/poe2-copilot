import type {
  ModelCallPatch,
  ModelCallRecorder,
  ModelCallRow,
} from '@poe2/model'
import { and, eq } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { conversations, messages, modelCalls } from '../schema/index.ts'
import { scoped } from './scope.ts'

function patchValues(patch: ModelCallPatch) {
  return {
    ...(patch.generationId === undefined
      ? {}
      : { generationId: patch.generationId }),
    ...(patch.provider === undefined ? {} : { provider: patch.provider }),
    ...(patch.inputTokens === undefined
      ? {}
      : { inputTokens: patch.inputTokens }),
    ...(patch.outputTokens === undefined
      ? {}
      : { outputTokens: patch.outputTokens }),
    ...(patch.cachedTokens === undefined
      ? {}
      : { cachedTokens: patch.cachedTokens }),
    ...(patch.cost === undefined ? {} : { cost: patch.cost }),
    ...(patch.ended === undefined ? {} : { ended: patch.ended }),
  }
}

async function insert(
  db: Db,
  row: ModelCallRow,
  scope: {
    userId: string | null
    conversationId: string | null
    messageId: string | null
  },
): Promise<string> {
  const [inserted] = await db
    .insert(modelCalls)
    .values({
      purpose: row.purpose,
      model: row.model,
      ...scope,
    })
    .returning({ id: modelCalls.id })
  if (inserted === undefined) throw new Error('the insert returned no row')
  return inserted.id
}

/**
 * The recorder for work that belongs to no user (the system module): the
 * row says what the caller says, and any row can be updated by id.
 */
export function createModelCallRecorder(db: Db): ModelCallRecorder {
  return {
    open: row =>
      insert(db, row, {
        userId: row.userId ?? null,
        conversationId: row.conversationId ?? null,
        messageId: row.messageId ?? null,
      }),
    async update(id, patch) {
      const values = patchValues(patch)
      if (Object.keys(values).length === 0) return
      await db.update(modelCalls).set(values).where(eq(modelCalls.id, id))
    },
  }
}

/**
 * The recorder of one user's layer: rows are written for that user whoever
 * the call names, a conversation or message that is not theirs is left off,
 * and only their rows can be updated.
 */
export function userModelCallRecorder(
  db: Db,
  userId: string,
): ModelCallRecorder {
  return {
    async open(row) {
      const [conversation] =
        row.conversationId === undefined
          ? []
          : await db
              .select({ id: conversations.id })
              .from(conversations)
              .where(
                and(
                  eq(conversations.id, row.conversationId),
                  scoped(conversations.userId, userId),
                ),
              )
      const [message] =
        row.messageId === undefined
          ? []
          : await db
              .select({ id: messages.id })
              .from(messages)
              .where(
                and(
                  eq(messages.id, row.messageId),
                  scoped(messages.userId, userId),
                ),
              )
      return insert(db, row, {
        userId,
        conversationId: conversation?.id ?? null,
        messageId: message?.id ?? null,
      })
    },
    async update(id, patch) {
      const values = patchValues(patch)
      if (Object.keys(values).length === 0) return
      await db
        .update(modelCalls)
        .set(values)
        .where(and(eq(modelCalls.id, id), scoped(modelCalls.userId, userId)))
    },
  }
}

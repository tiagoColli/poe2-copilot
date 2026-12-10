import type { SessionData } from '@poe2/db/chat'
import type {
  AdminConversationDetail,
  AdminConversationPage,
} from '@poe2/shapes'
import { z } from 'zod'
import { sendJson } from '../http-json.ts'
import { encodeCursor, pageParams } from './admin-cursor.ts'
import { ApiError, type ApiRoute } from './api.ts'

type Admin = NonNullable<SessionData['admin']>

export type AdminConversationData = {
  admin?: Pick<Admin, 'pageConversations' | 'conversationDetail'>
}

const idParam = z.uuid()

/** Every user's conversations and one conversation with every step. Admin only. */
export function adminConversationRoutes(): ApiRoute<AdminConversationData>[] {
  return [
    {
      method: 'GET',
      pattern: '/api/admin/conversations',
      access: 'admin',
      handle: async ({ res, data, url }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const { limit, after, userId } = pageParams(url)
        const page = await data.admin.pageConversations({
          ...(limit !== undefined && { limit }),
          ...(after !== undefined && { after }),
          ...(userId !== undefined && { userId }),
        })
        const body: AdminConversationPage = {
          items: page.items.map(item => ({
            ...item,
            updatedAt: item.updatedAt.toISOString(),
          })),
          next: page.next === null ? null : encodeCursor(page.next),
        }
        sendJson(res, 200, body)
      },
    },
    {
      method: 'GET',
      pattern: '/api/admin/conversations/:id',
      access: 'admin',
      handle: async ({ res, data, params }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const id = idParam.safeParse(params.id)
        if (!id.success) throw new ApiError(404, 'not_found')
        const detail = await data.admin.conversationDetail(id.data)
        if (detail === undefined) throw new ApiError(404, 'not_found')
        const { conversation } = detail
        const body: AdminConversationDetail = {
          conversation: {
            id: conversation.id,
            userId: conversation.userId,
            userEmail: detail.user?.email ?? null,
            userName: detail.user?.name ?? null,
            title: conversation.title,
            archived: conversation.archivedAt !== null,
            createdAt: conversation.createdAt.toISOString(),
            updatedAt: conversation.updatedAt.toISOString(),
          },
          summary: detail.summary,
          path: detail.path.map(message => ({
            id: message.id,
            role: message.role,
            status: message.status,
            parts: message.parts,
            createdAt: message.createdAt.toISOString(),
          })),
          problems: detail.problems,
          otherVersions: detail.otherVersions,
          modelCalls: detail.modelCalls.map(call => ({
            id: call.id,
            messageId: call.messageId,
            purpose: call.purpose,
            model: call.model,
            provider: call.provider,
            inputTokens: call.inputTokens,
            outputTokens: call.outputTokens,
            cachedTokens: call.cachedTokens,
            cost: call.cost,
            ended: call.ended,
            createdAt: call.createdAt.toISOString(),
          })),
          toolCalls: detail.toolCalls.map(call => ({
            id: call.id,
            messageId: call.messageId,
            toolCallId: call.toolCallId,
            name: call.name,
            arguments: call.arguments,
            result: call.result,
            status: call.status,
            durationMs: call.durationMs,
            origins: call.origins,
            createdAt: call.createdAt.toISOString(),
          })),
          cost: detail.cost,
        }
        sendJson(res, 200, body)
      },
    },
  ]
}

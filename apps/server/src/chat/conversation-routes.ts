import type { Conversation } from '@poe2/db/chat'
import type { ConversationItem, PathMessage } from '@poe2/shapes'
import { z } from 'zod'
import { readJsonInput, sendJson } from '../http-json.ts'
import { ApiError, type ApiRoute, type ApiUser } from './api.ts'
import {
  MAX_MESSAGE_CHARS,
  type ConversationRead,
  type ConversationService,
} from './conversation-service.ts'

const MAX_TITLE_CHARS = 120

const idParam = z.uuid()

const titleField = z.string().trim().min(1).max(MAX_TITLE_CHARS)
const createBody = z.strictObject({ title: titleField.optional() })
const renameBody = z.strictObject({ title: titleField })
const editBody = z.strictObject({
  clientId: z.string().min(1).max(200),
  text: z
    .string()
    .max(MAX_MESSAGE_CHARS)
    .refine(text => text.trim().length > 0, 'the text is empty'),
})

export function toItem(conversation: Conversation): ConversationItem {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  }
}

function toPathMessage(message: ConversationRead['path'][number]): PathMessage {
  return {
    id: message.id,
    role: message.role,
    status: message.status,
    parts: message.parts,
    createdAt: message.createdAt.toISOString(),
  }
}

export function toReadBody(read: ConversationRead) {
  return {
    conversation: toItem(read.conversation),
    path: read.path.map(toPathMessage),
    problems: read.problems,
    archived: read.archived,
    summary: read.summary,
  }
}

async function jsonBody(
  req: Parameters<typeof readJsonInput>[0],
): Promise<unknown> {
  const read = await readJsonInput(req)
  if (!('input' in read)) throw new ApiError(read.status, read.error)
  return read.input
}

/** A malformed id is a conversation that does not exist. */
function uuidParam(value: string | undefined): string {
  const parsed = idParam.safeParse(value)
  if (!parsed.success) throw new ApiError(404, 'not_found')
  return parsed.data
}

export type ConversationRoutesDeps<Data> = {
  /** The service over one request's data layer. */
  serviceFor: (data: Data, user: ApiUser) => ConversationService
}

/** The plain routes around a conversation; the streamed turn is elsewhere. */
export function conversationRoutes<Data>({
  serviceFor,
}: ConversationRoutesDeps<Data>): ApiRoute<Data>[] {
  return [
    {
      method: 'POST',
      pattern: '/api/conversations',
      access: 'session',
      handle: async ({ req, res, data, user }) => {
        const body = createBody.parse(await jsonBody(req))
        const created = await serviceFor(data, user).create({
          ...(body.title !== undefined && { title: body.title }),
        })
        sendJson(res, 201, toItem(created))
      },
    },
    {
      method: 'GET',
      pattern: '/api/conversations',
      access: 'session',
      handle: async ({ res, data, user }) => {
        const list = await serviceFor(data, user).list()
        sendJson(res, 200, list.map(toItem))
      },
    },
    {
      method: 'GET',
      pattern: '/api/conversations/:id',
      access: 'session',
      handle: async ({ res, data, user, params }) => {
        const read = await serviceFor(data, user).read(uuidParam(params.id))
        sendJson(res, 200, toReadBody(read))
      },
    },
    {
      method: 'PATCH',
      pattern: '/api/conversations/:id',
      access: 'session',
      handle: async ({ req, res, data, user, params }) => {
        const id = uuidParam(params.id)
        const { title } = renameBody.parse(await jsonBody(req))
        sendJson(
          res,
          200,
          toItem(await serviceFor(data, user).rename(id, title)),
        )
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/conversations/:id',
      access: 'session',
      handle: async ({ res, data, user, params }) => {
        await serviceFor(data, user).remove(uuidParam(params.id))
        res.writeHead(204).end()
      },
    },
    {
      method: 'POST',
      pattern: '/api/conversations/:id/messages/:messageId/edit',
      access: 'session',
      handle: async ({ req, res, data, user, params }) => {
        const conversationId = uuidParam(params.id)
        const messageId = uuidParam(params.messageId)
        const body = editBody.parse(await jsonBody(req))
        const read = await serviceFor(data, user).edit({
          conversationId,
          messageId,
          ...body,
        })
        sendJson(res, 200, toReadBody(read))
      },
    },
    {
      method: 'POST',
      pattern: '/api/conversations/:id/messages/:messageId/regenerate',
      access: 'session',
      handle: async ({ res, data, user, params }) => {
        const conversationId = uuidParam(params.id)
        const messageId = uuidParam(params.messageId)
        const read = await serviceFor(data, user).regenerate({
          conversationId,
          messageId,
        })
        sendJson(res, 200, toReadBody(read))
      },
    },
  ]
}

import { chatSendBody } from '@poe2/shapes'
import { z } from 'zod'
import { readJsonInput, sendJson } from '../http-json.ts'
import { ApiError, type ApiRoute } from './api.ts'
import type { ChatData } from './chat-data.ts'
import { MAX_MESSAGE_CHARS } from './conversation-service.ts'
import { startChatTurn, type ChatTurnDeps } from './turn.ts'
import { streamTurn } from './turn-stream.ts'

const uuid = z.uuid()

const sendBody = chatSendBody(MAX_MESSAGE_CHARS)

const stopBody = z.strictObject({ messageId: z.string().max(100).optional() })

async function jsonBody(
  req: Parameters<typeof readJsonInput>[0],
): Promise<unknown> {
  const read = await readJsonInput(req)
  if (!('input' in read)) throw new ApiError(read.status, read.error)
  return read.input
}

/** A malformed id is a conversation that does not exist. */
function conversationId(value: string | undefined): string {
  const parsed = uuid.safeParse(value)
  if (!parsed.success) throw new ApiError(404, 'not_found')
  return parsed.data
}

export type ChatRoutesDeps = {
  turn: ChatTurnDeps
  /** Milliseconds of silence before the stream sends a keep-alive; the default is 10 seconds. */
  keepAliveMs?: number
}

/**
 * `POST /api/chat` answers a conversation as a message stream; `POST
 * /api/chat/:id/stop` stops its running turn. The turn belongs to the server,
 * not to the request: a closed browser does not end it.
 */
export function chatRoutes({
  turn,
  keepAliveMs,
}: ChatRoutesDeps): ApiRoute<ChatData>[] {
  return [
    {
      method: 'POST',
      pattern: '/api/chat',
      access: 'session',
      handle: async ({ req, res, user, data }) => {
        const body = sendBody.parse(await jsonBody(req))
        const started = await startChatTurn(turn, {
          user,
          data,
          conversationId: conversationId(body.conversationId),
          ...(body.message && { message: body.message }),
        })
        streamTurn({
          events: started.events,
          response: res,
          ...(keepAliveMs !== undefined && { keepAliveMs }),
        })
      },
    },
    {
      method: 'POST',
      pattern: '/api/chat/:id/stop',
      access: 'session',
      handle: async ({ req, res, data, params }) => {
        const id = conversationId(params.id)
        const { messageId } = stopBody.parse(await jsonBody(req))
        if ((await data.conversations.get(id)) === undefined) {
          throw new ApiError(404, 'not_found')
        }
        const mine =
          messageId === undefined || turn.registry.isTurnOf(id, messageId)
        const stopped = mine && (await turn.registry.stop(id, 'user'))
        sendJson(res, 200, { stopped })
      },
    },
  ]
}

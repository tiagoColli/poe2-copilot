import { loadedSkills } from '@poe2/core'
import { NotAnAnswerError, StreamingError, type UserData } from '@poe2/db/chat'
import {
  ratingBodySchema,
  reportBodySchema,
  type FeedbackState,
} from '@poe2/shapes'
import { z } from 'zod'
import { readJsonInput, sendJson } from '../http-json.ts'
import { ApiError, type ApiRoute } from './api.ts'

/** What the rating and report routes read and write of the user's data layer. */
export type FeedbackData = {
  messages: Pick<UserData['messages'], 'head' | 'get'>
  feedback: Pick<UserData['feedback'], 'set' | 'clear' | 'listForConversation'>
  reports: Pick<UserData['reports'], 'create' | 'listForConversation'>
}

const idParam = z.uuid()

/** A malformed id is one that does not exist. */
function uuidParam(value: string | undefined): string {
  const parsed = idParam.safeParse(value)
  if (!parsed.success) throw new ApiError(404, 'not_found')
  return parsed.data
}

async function jsonBody(
  req: Parameters<typeof readJsonInput>[0],
): Promise<unknown> {
  const read = await readJsonInput(req)
  if (!('input' in read)) throw new ApiError(read.status, read.error)
  return read.input
}

/**
 * The message, when it is the caller's and in that conversation; anything
 * else is not found, with no hint which. An answer still streaming and a user
 * message cannot be rated or reported.
 */
async function ownAnswer(
  data: FeedbackData,
  conversationId: string,
  messageId: string,
  { settled }: { settled: boolean },
) {
  const head = await data.messages.head(messageId)
  if (head?.conversationId !== conversationId) {
    throw new ApiError(404, 'not_found')
  }
  if (settled) {
    if (head.role !== 'assistant') throw new ApiError(400, 'wrong_message_role')
    if (head.status === 'streaming') {
      throw new ApiError(409, 'message_streaming')
    }
  }
  return head
}

/** The skills the answer loaded; an answer whose parts no longer validate has none to read. */
async function skillsOf(
  data: FeedbackData,
  messageId: string,
): Promise<string[]> {
  try {
    const message = await data.messages.get(messageId)
    return message === undefined ? [] : loadedSkills(message.parts)
  } catch {
    return []
  }
}

/** Thumbs up or down on an answer, a report with a copy for the developers, and what the caller did so far. */
export function feedbackRoutes(): ApiRoute<FeedbackData>[] {
  return [
    {
      method: 'PUT',
      pattern: '/api/conversations/:id/messages/:messageId/rating',
      access: 'session',
      handle: async ({ req, res, data, params }) => {
        const conversationId = uuidParam(params.id)
        const messageId = uuidParam(params.messageId)
        const { rating } = ratingBodySchema.parse(await jsonBody(req))
        await ownAnswer(data, conversationId, messageId, { settled: true })
        await data.feedback.set(messageId, rating)
        sendJson(res, 200, { rating })
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/conversations/:id/messages/:messageId/rating',
      access: 'session',
      handle: async ({ res, data, params }) => {
        const conversationId = uuidParam(params.id)
        const messageId = uuidParam(params.messageId)
        await ownAnswer(data, conversationId, messageId, { settled: false })
        await data.feedback.clear(messageId)
        res.writeHead(204).end()
      },
    },
    {
      method: 'POST',
      pattern: '/api/conversations/:id/messages/:messageId/report',
      access: 'session',
      handle: async ({ req, res, data, params }) => {
        const conversationId = uuidParam(params.id)
        const messageId = uuidParam(params.messageId)
        const { comment } = reportBodySchema.parse(await jsonBody(req))
        await ownAnswer(data, conversationId, messageId, { settled: true })
        try {
          const made = await data.reports.create({
            messageId,
            conversationId,
            comment,
            loadedSkills: await skillsOf(data, messageId),
          })
          if (made === undefined) throw new ApiError(404, 'not_found')
          sendJson(res, made.created ? 201 : 200, { reported: true })
        } catch (error) {
          if (error instanceof NotAnAnswerError) {
            throw new ApiError(400, 'wrong_message_role')
          }
          if (error instanceof StreamingError) {
            throw new ApiError(409, 'message_streaming')
          }
          throw error
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/conversations/:id/feedback',
      access: 'session',
      handle: async ({ res, data, params }) => {
        const conversationId = uuidParam(params.id)
        const [rated, reported] = await Promise.all([
          data.feedback.listForConversation(conversationId),
          data.reports.listForConversation(conversationId),
        ])
        const state: FeedbackState = {
          ratings: Object.fromEntries(
            rated.map(row => [row.messageId, row.rating]),
          ),
          reported,
        }
        sendJson(res, 200, state)
      },
    },
  ]
}

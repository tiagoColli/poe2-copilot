import {
  apiErrorSchema,
  conversationItemSchema,
  conversationListSchema,
  conversationReadSchema,
  stopResultSchema,
  type ConversationItem,
  type MessageStatus,
} from '@poe2/shapes'
import { safeValidateUIMessages, type UIMessage } from 'ai'
import { paths } from './paths'

/** Any call answered 401: the session is gone. */
export class SignedOut extends Error {
  constructor() {
    super('signed out')
    this.name = 'SignedOut'
  }
}

/** A call the server refused or answered in a shape the screen does not know. */
export class ApiFailure extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(status: number, code?: string, message?: string) {
    super(message ?? `the server answered ${String(status)}`)
    this.name = 'ApiFailure'
    this.status = status
    this.code = code
  }
}

export type ConversationView = {
  conversation: ConversationItem
  messages: UIMessage[]
  statuses: Record<string, MessageStatus>
  archived: boolean
  summary: string | null
}

async function failure(response: Response): Promise<Error> {
  if (response.status === 401) return new SignedOut()
  const body = apiErrorSchema.safeParse(await response.json().catch(() => ({})))
  return new ApiFailure(
    response.status,
    body.success ? body.data.error : undefined,
    body.success ? body.data.message : undefined,
  )
}

async function send(
  path: string,
  method: string,
  body?: unknown,
): Promise<Response> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (!response.ok) throw await failure(response)
  return response
}

async function parsed<T>(
  response: Response,
  schema: {
    safeParse: (
      input: unknown,
    ) => { success: true; data: T } | { success: false }
  },
): Promise<T> {
  const result = schema.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new ApiFailure(response.status, 'bad_response')
  return result.data
}

export async function toView(body: unknown): Promise<ConversationView> {
  const read = conversationReadSchema.safeParse(body)
  if (!read.success) throw new ApiFailure(200, 'bad_response')
  // the validator refuses an empty list
  const validated =
    read.data.path.length === 0
      ? { success: true as const, data: [] as UIMessage[] }
      : await safeValidateUIMessages({
          messages: read.data.path.map(({ id, role, parts }) => ({
            id,
            role,
            parts,
          })),
        })
  if (!validated.success) throw new ApiFailure(200, 'bad_response')
  return {
    conversation: read.data.conversation,
    messages: validated.data,
    statuses: Object.fromEntries(
      read.data.path.map(message => [message.id, message.status]),
    ),
    archived: read.data.archived,
    summary: read.data.summary,
  }
}

export async function listConversations(): Promise<ConversationItem[]> {
  const response = await send(paths.conversations, 'GET')
  return parsed(response, conversationListSchema)
}

export async function readConversation(id: string): Promise<ConversationView> {
  const response = await send(paths.conversation(id), 'GET')
  return toView(await response.json().catch(() => null))
}

export async function createConversation(): Promise<ConversationItem> {
  const response = await send(paths.conversations, 'POST', {})
  return parsed(response, conversationItemSchema)
}

export async function renameConversation(
  id: string,
  title: string,
): Promise<ConversationItem> {
  const response = await send(paths.conversation(id), 'PATCH', { title })
  return parsed(response, conversationItemSchema)
}

/** A conversation that is already gone is a success. */
export async function deleteConversation(id: string): Promise<void> {
  try {
    await send(paths.conversation(id), 'DELETE')
  } catch (error) {
    if (error instanceof ApiFailure && error.status === 404) return
    throw error
  }
}

async function viewOf(response: Response): Promise<ConversationView> {
  return toView(await response.json().catch(() => null))
}

export async function regenerate(
  conversationId: string,
  messageId: string,
): Promise<ConversationView> {
  return viewOf(await send(paths.regenerate(conversationId, messageId), 'POST'))
}

export async function editMessage(
  conversationId: string,
  messageId: string,
  body: { clientId: string; text: string },
): Promise<ConversationView> {
  return viewOf(await send(paths.edit(conversationId, messageId), 'POST', body))
}

export async function stopTurn(
  conversationId: string,
  messageId?: string,
): Promise<boolean> {
  const response = await send(
    paths.stop(conversationId),
    'POST',
    messageId === undefined ? {} : { messageId },
  )
  const body = await parsed(response, stopResultSchema)
  return body.stopped
}

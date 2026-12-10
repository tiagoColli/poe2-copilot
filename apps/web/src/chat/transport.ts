import { DefaultChatTransport, type UIMessage } from 'ai'
import { paths } from '../api/paths'
import { textOfParts } from './message-text'

/** The body the chat route accepts: no extra fields. */
export type ChatRequestBody = {
  conversationId: string
  message?: { clientId: string; text: string }
}

/**
 * A send carries the user message the client just added; a regenerate or an
 * edit already changed the server's copy, so it carries only the conversation.
 */
export function chatRequestBody(
  id: string,
  messages: readonly UIMessage[],
  freshIds: ReadonlySet<string>,
): ChatRequestBody {
  const last = messages.at(-1)
  if (last?.role === 'user' && freshIds.has(last.id)) {
    return {
      conversationId: id,
      message: { clientId: last.id, text: textOfParts(last.parts) },
    }
  }
  return { conversationId: id }
}

export function createChatTransport(freshIds: ReadonlySet<string>) {
  return new DefaultChatTransport<UIMessage>({
    api: paths.chat,
    credentials: 'same-origin',
    prepareSendMessagesRequest: ({ id, messages }) => ({
      body: chatRequestBody(id, messages, freshIds),
    }),
  })
}

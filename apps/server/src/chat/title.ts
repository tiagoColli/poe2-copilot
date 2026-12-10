import type { Logger } from '@poe2/core'
import type { Bound } from '@poe2/model'
import type { ChatData } from './chat-data.ts'

export const TITLE_MAX_CHARS = 80
const FALLBACK_CHARS = 60

const TITLE_INSTRUCTIONS =
  'Write a title of at most six words for this conversation. Reply with the title only: no quotes, no punctuation at the end.'

/** One line, no markup or quotes, at most 80 characters; empty when nothing is left. */
export function sanitizeTitle(raw: string): string {
  const firstLine =
    raw
      .split('\n')
      .map(line => line.trim())
      .find(line => line.length > 0) ?? ''
  return firstLine
    .replace(/^#+\s*/, '')
    .replace(/[<>]/g, '')
    .replace(/^["'`“”]+|["'`“”]+$/g, '')
    .trim()
    .slice(0, TITLE_MAX_CHARS)
    .trim()
}

/** The first 60 characters of what the user wrote, on one line. */
export function fallbackTitle(userText: string): string {
  return sanitizeTitle(userText.replace(/\s+/g, ' ')).slice(0, FALLBACK_CHARS)
}

/**
 * Sets the conversation's title after its first answer: the model's, or the
 * first words of the question when the call fails or there is no answer text.
 * The write is conditional, so a title the user set meanwhile wins. Never throws.
 */
export async function titleConversation({
  data,
  bound,
  conversationId,
  userText,
  answerText,
  logger,
  signal,
}: {
  data: Pick<ChatData, 'conversations'>
  bound: Pick<Bound, 'generate'>
  conversationId: string
  userText: string
  answerText: string
  logger: Logger
  signal?: AbortSignal
}): Promise<void> {
  try {
    let title = ''
    if (answerText.trim() !== '') {
      try {
        const result = await bound.generate({
          purpose: 'title',
          instructions: TITLE_INSTRUCTIONS,
          prompt: `User: ${userText.slice(0, 1000)}\n\nAssistant: ${answerText.slice(0, 1000)}`,
          ...(signal && { abortSignal: signal }),
        })
        title = sanitizeTitle(result.text)
      } catch (err) {
        logger.error({ err, conversationId }, 'title call failed')
      }
    }
    if (title === '') title = fallbackTitle(userText)
    if (title === '') return
    await data.conversations.setGeneratedTitle(conversationId, title)
  } catch (err) {
    logger.error({ err, conversationId }, 'title write failed')
  }
}

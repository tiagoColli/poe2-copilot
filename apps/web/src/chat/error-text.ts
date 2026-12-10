import { clip } from './clip'

const KNOWN: Record<string, string> = {
  'paste-too-long': 'A pasted item is too long. Paste a shorter one.',
  'too-many-items': 'There are too many pasted items in one message.',
  turn_running:
    'This conversation is already being answered. Wait for it to finish or stop it first.',
  rate_limited:
    'You have reached the message limit for this hour. Try again later.',
  too_many_turns:
    'You have two answers running already. Wait for one to finish, then send again.',
  archived: 'This conversation is archived, so it cannot take new messages.',
  duplicate_message: 'That message was already sent and answered.',
  shutting_down: 'The app is restarting. Try again in a few seconds.',
  spend_cap: 'You have reached your usage limit. It resets automatically.',
  usage_unavailable:
    'Your usage could not be checked right now. Try again in a moment.',
  too_many_conversations:
    'You have too many conversations. Delete some before starting a new one.',
  conversation_damaged: 'This conversation could not be read. Start a new one.',
  nothing_to_answer: 'Nothing to answer here. Send a message first.',
  message_streaming: 'That answer is still being written.',
  forbidden: 'You are not allowed to do that.',
  not_found: 'That conversation no longer exists.',
  internal: 'Something went wrong on the server. Try again.',
}

/** A readable sentence for a server error code, when the code is known. */
export function codeText(code: string | undefined): string | undefined {
  return code === undefined ? undefined : KNOWN[code]
}

/** A readable, clipped reason from a failed chat request. */
export function errorText(error: Error): string {
  let text = error.message
  try {
    const body: unknown = JSON.parse(text)
    if (typeof body === 'object' && body !== null) {
      const { message, error: code } = body as {
        message?: unknown
        error?: unknown
      }
      if (typeof message === 'string') text = message
      else if (typeof code === 'string') text = KNOWN[code] ?? code
    }
  } catch {
    // not JSON: the text is the reason
  }
  return clip(text)
}

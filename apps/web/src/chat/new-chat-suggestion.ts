import { NEW_CHAT_IDLE_MS, NEW_CHAT_USER_TURNS } from './chat-settings'

/** True when the chat has been idle long enough or has grown long enough. */
export function shouldSuggestNewChat({
  updatedAt,
  userTurns,
  now,
}: {
  updatedAt: string
  userTurns: number
  now: number
}): boolean {
  const idle = now - new Date(updatedAt).getTime()
  return idle >= NEW_CHAT_IDLE_MS || userTurns >= NEW_CHAT_USER_TURNS
}

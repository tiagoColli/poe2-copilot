import type { conversations } from '../schema/index.ts'
import type { PathResult, StoredMessage } from './read-path.ts'

export type Conversation = typeof conversations.$inferSelect

/**
 * One conversation as a reader sees it: the row, its current path, and whether
 * it is archived (read-only, with a summary in place of its messages). The
 * data layer and the conversation service both use this one type.
 */
export type ConversationView = PathResult & {
  conversation: Conversation
  path: StoredMessage[]
  archived: boolean
  summary: string | null
}

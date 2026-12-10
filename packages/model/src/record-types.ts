export type Purpose = 'chat' | 'title' | 'summary' | 'memory'

/** How a model call ended: the SDK's finish reasons, or a stop or failure it did not report. */
export type CallEnd =
  | 'stop'
  | 'length'
  | 'content-filter'
  | 'tool-calls'
  | 'error'
  | 'other'
  | 'aborted'

/** Who and what a call is for. Every field is optional: a job has no conversation. */
export type Scope = {
  userId?: string
  conversationId?: string
  messageId?: string
}

/** What is known when a call starts. */
export type ModelCallRow = {
  purpose: Purpose
  model: string
  userId?: string
  conversationId?: string
  messageId?: string
}

/** What is learned later: the generation id, then the usage and how it ended. */
export type ModelCallPatch = {
  generationId?: string
  provider?: string
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number
  cost?: number
  ended?: CallEnd
}

/**
 * Where a call is written. The database layer implements it; this package
 * only calls it, so it imports no database code.
 */
export type ModelCallRecorder = {
  /** Writes the row and answers its id. */
  open(row: ModelCallRow): Promise<string>
  update(id: string, patch: ModelCallPatch): Promise<void>
}

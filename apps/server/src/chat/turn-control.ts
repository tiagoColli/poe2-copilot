/** Why a turn is stopped: the user pressed stop, the process is shutting down, or the user is being deleted. */
export type StopReason = 'user' | 'shutdown' | 'user_deleted'

/**
 * What the conversation routes need to know about running turns. The turn
 * registry implements it; the default knows of none.
 */
export type TurnControl = {
  isRunning(conversationId: string): boolean
  /**
   * Stops the turn and resolves once it has made its final save, or after a
   * short bound. True when a turn was running and this call stopped it.
   */
  stop(conversationId: string, reason?: StopReason): Promise<boolean>
}

export const noTurns: TurnControl = {
  isRunning: () => false,
  stop: () => Promise.resolve(false),
}

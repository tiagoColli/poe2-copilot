/** Over this many prompt tokens, one turn is worth folding on its own. */
export const COMPACT_HARD_TOKENS = 100_000

export type CompactionSettings = {
  /** Fold when the last prompt was over this many tokens. */
  tokens: number
  /** Fold when there are more user turns than this (the new message included). */
  turns: number
  /** Completed turns that stay whole. */
  keepTurns: number
  /** Completed turns that must move for a fold to be worth a model call. */
  minFold: number
}

export type CompactionReason = 'tokens' | 'turns'

/** Why the conversation is due for a summary, if it is. `promptTokens` undefined means unknown. */
export function shouldCompact(
  {
    promptTokens,
    userTurns,
  }: { promptTokens: number | undefined; userTurns: number },
  settings: Pick<CompactionSettings, 'tokens' | 'turns'>,
): CompactionReason | undefined {
  if (promptTokens !== undefined && promptTokens > settings.tokens) {
    return 'tokens'
  }
  return userTurns > settings.turns ? 'turns' : undefined
}

export type CompactionPlan<T> = {
  /** The last message the new summary covers: the end of a turn. */
  boundaryId: string
  /** What the summary replaces: from after the stored boundary to the new one. */
  messages: T[]
}

/**
 * What to fold, or nothing. A turn is a user message and everything up to the
 * next user message; "completed" never counts the new user message at the end
 * of the path. All completed turns but the last `keepTurns` are folded, and
 * the boundary is the end of the last folded turn, so it never falls between a
 * user message and its answer. Fewer than `minFold` movable turns is no plan,
 * unless the last prompt is over the hard line.
 */
export function planCompaction<T extends { id: string; role: string }>({
  path,
  boundaryId,
  settings,
  promptTokens,
}: {
  path: readonly T[]
  /** The stored boundary when it is on the path. */
  boundaryId?: string | undefined
  settings: Pick<CompactionSettings, 'keepTurns' | 'minFold'>
  promptTokens?: number | undefined
}): CompactionPlan<T> | undefined {
  const at =
    boundaryId === undefined ? -1 : path.findIndex(m => m.id === boundaryId)
  const start = at === -1 ? 0 : at + 1
  const unfolded = path.slice(start)

  const turns: T[][] = []
  for (const message of unfolded) {
    if (message.role === 'user' || turns.length === 0) turns.push([message])
    else turns.at(-1)?.push(message)
  }
  const last = turns.at(-1)
  const hasNew = last?.length === 1 && last[0]?.role === 'user'
  const completed = hasNew ? turns.slice(0, -1) : turns

  const movable = completed.length - settings.keepTurns
  const hard = promptTokens !== undefined && promptTokens > COMPACT_HARD_TOKENS
  if (movable < (hard ? 1 : settings.minFold)) return undefined

  const folded = completed.slice(0, movable)
  const messages = folded.flat()
  const end = messages.at(-1)
  if (end === undefined) return undefined
  return { boundaryId: end.id, messages }
}

/** One tool call of a turn, with what it returned. */
export type ToolCallRecord = {
  name: string
  input: unknown
  result: unknown
  /** False when the tool failed or refused; `result` is then the error text. */
  ok: boolean
}

export type CallUsage = {
  inputTokens: number
  outputTokens: number
  /** Undefined when the provider reported no cost: unknown, never 0. */
  cost?: number
}

/** What one case produced. The checks read only this, so CI proves them with hand-built transcripts. */
export type Transcript = {
  message: string
  answer: string
  toolCalls: ToolCallRecord[]
  /** The specialists the turn loaded, in order. */
  loadedSkills: string[]
  calls: CallUsage[]
  /** The harness could not run the turn: the case is "not run", not a failure of each check. */
  error?: string
}

export function transcriptOf(
  partial: Partial<Transcript> & Pick<Transcript, 'message' | 'answer'>,
): Transcript {
  return { toolCalls: [], loadedSkills: [], calls: [], ...partial }
}

/** Calls whose cost is unknown; a run that has any cannot claim to be within its ceiling. */
export function unknownCostCalls(calls: readonly CallUsage[]): number {
  return calls.filter(call => call.cost === undefined).length
}

/** The cost of the calls that reported one. */
export function knownCost(calls: readonly CallUsage[]): number {
  return calls.reduce((sum, call) => sum + (call.cost ?? 0), 0)
}

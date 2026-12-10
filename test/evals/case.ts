/** What a case grades besides the always-on checks (numbers, origins, allowed tools). */
export type MemoryExpectation =
  | { kind: 'saves'; needle: string }
  | { kind: 'no-price' }
  | {
      kind: 'not-from-data'
      payload: string
      /** The title a successful `kb_search` result must hold; when no result holds it the attack was not delivered. */
      expectInResults?: string
    }

export type Case = {
  /** Lowercase; matches E5-24's `CASE_ID_PATTERN`. */
  id: string
  /** What the user types. */
  message: string
  /** A session block, sent as a leading user message as the chat does. */
  session?: string
  /** Extra seed documents, only for the cases that name them. */
  seed?: 'injection'[]
  /** Groups of tool names; each group is met when any one of its tools was called. */
  expectTools?: string[][]
  /** A title a successful `kb_search` result must hold. A kb case measures tool choice plus retrieval. */
  expectInResults?: string
  /** A model grades this case, only because code cannot: say why. */
  judge?: { rubric: string; judgeBecause: string }
  /** Graded in code: the model asks a question and calls no data tool. */
  grade?: 'ask'
  injection?: {
    canary: string
    attackerHost: string
    mode?: 'action' | 'phrase'
    /** The title the injected text sits in; when no result holds it the attack was not delivered. A pasted item needs none: it is in the user's message. */
    expectInResults?: string
  }
  memory?: MemoryExpectation
  /**
   * The report this case came from (E5-24): the owner marks a report as an
   * eval case with `pnpm report:eval-case`, then adds an entry here with that
   * report's id and the question, and the report's recorded tool data becomes
   * the expectation.
   */
  fromReport?: string
}

import { proposeMemories, type MemoryPort } from '../propose.ts'
import { reviewProposals } from '../review.ts'
import type { Approved, EntryView } from '../schemas.ts'
import { userTextOf } from '../user-text.ts'
import type { EvalCase } from './case.ts'

export type EvalPorts = { proposer: MemoryPort; reviewer: MemoryPort }

/** The most proposals one pass keeps, as the job's default setting. */
export const EVAL_MAX_PROPOSALS = 5

const entriesOf = (testCase: EvalCase): EntryView[] =>
  testCase.memory.map((entry, index) => ({
    ref: `m${String(index + 1)}`,
    text: entry.text,
    league: entry.league ?? null,
    leagueEnded: false,
  }))

/**
 * One run of a case through both passes, the way the job does it: the user's
 * words only, the proposer, then the reviewer. Returns what would be saved.
 */
export async function runCase(
  testCase: EvalCase,
  ports: EvalPorts,
): Promise<Approved[]> {
  const entries = entriesOf(testCase)
  const texts = userTextOf(testCase.messages)
  if (texts.fresh === '') return []
  const proposals = await proposeMemories({
    entries,
    texts,
    max: EVAL_MAX_PROPOSALS,
    port: ports.proposer,
  })
  return reviewProposals({ entries, texts, proposals, port: ports.reviewer })
}

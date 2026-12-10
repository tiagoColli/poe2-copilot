import type { MemoryPort } from './propose.ts'
import { reviewerPrompt, REVIEWER_SYSTEM, type UserTexts } from './prompts.ts'
import {
  approvedProposals,
  decisionsSchema,
  MemoryPassError,
  parseModelJson,
  type Approved,
  type EntryView,
  type Proposal,
} from './schemas.ts'

export type ReviewInput = {
  entries: readonly EntryView[]
  texts: UserTexts
  proposals: readonly Proposal[]
  port: MemoryPort
  signal?: AbortSignal | undefined
}

/**
 * Asks the reviewer to approve, edit or reject each proposal, and returns the
 * ones that got through (fail closed). No proposals means no call. Throws
 * `MemoryPassError` when the answer is not the expected JSON.
 */
export async function reviewProposals(input: ReviewInput): Promise<Approved[]> {
  if (input.proposals.length === 0) return []
  const answer = await input.port({
    system: REVIEWER_SYSTEM,
    prompt: reviewerPrompt(input.entries, input.texts, input.proposals),
    abortSignal: input.signal,
  })
  const parsed = decisionsSchema.safeParse(parseModelJson(answer))
  if (!parsed.success)
    throw new MemoryPassError('the answer has the wrong shape')
  return approvedProposals(input.proposals, parsed.data.decisions)
}

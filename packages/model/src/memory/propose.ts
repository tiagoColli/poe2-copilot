import { proposerPrompt, PROPOSER_SYSTEM, type UserTexts } from './prompts.ts'
import {
  cleanProposals,
  MemoryPassError,
  parseModelJson,
  proposalsSchema,
  type EntryView,
  type Proposal,
} from './schemas.ts'

/** The model call, as a function: the caller records and bills it. */
export type MemoryPort = (request: {
  system: string
  /** The one user message. */
  prompt: string
  abortSignal?: AbortSignal | undefined
}) => Promise<string>

export type ProposeInput = {
  entries: readonly EntryView[]
  texts: UserTexts
  /** The most proposals kept. */
  max: number
  port: MemoryPort
  signal?: AbortSignal | undefined
}

/**
 * Asks the proposer for changes from the user's words. Throws `MemoryPassError`
 * when the answer is not the expected JSON, and what the port throws.
 */
export async function proposeMemories(
  input: ProposeInput,
): Promise<Proposal[]> {
  const answer = await input.port({
    system: PROPOSER_SYSTEM,
    prompt: proposerPrompt(input.entries, input.texts, input.max),
    abortSignal: input.signal,
  })
  const parsed = proposalsSchema.safeParse(parseModelJson(answer))
  if (!parsed.success)
    throw new MemoryPassError('the answer has the wrong shape')
  return cleanProposals(parsed.data.proposals, {
    entryRefs: new Set(input.entries.map(entry => entry.ref)),
    max: input.max,
  })
}

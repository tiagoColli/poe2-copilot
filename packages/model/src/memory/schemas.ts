import { memoryTextSchema } from '@poe2/core'
import { z } from 'zod'

/**
 * What the proposer answers. Flat on purpose: no union, no length bound. The
 * per-action fields and the cap are checked in code after parsing.
 */
export const proposalsSchema = z.object({
  proposals: z.array(
    z.object({
      action: z.enum(['add', 'update', 'remove']),
      ref: z.string().nullish(),
      text: z.string().nullish(),
      league: z.string().nullish(),
    }),
  ),
})

/** What the reviewer answers, one decision per proposal. */
export const decisionsSchema = z.object({
  decisions: z.array(
    z.object({
      ref: z.string(),
      verdict: z.enum(['approve', 'edit', 'reject']),
      text: z.string().nullish(),
    }),
  ),
})

/** A pass could not read the model's answer. */
export class MemoryPassError extends Error {
  override name = 'MemoryPassError'
}

/** The JSON object in a model's text: the whole text, a fenced block or the outermost braces. */
export function parseModelJson(text: string): unknown {
  const candidates = [text.trim()]
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fenced?.[1] !== undefined) candidates.push(fenced[1].trim())
  const open = text.indexOf('{')
  const close = text.lastIndexOf('}')
  if (open >= 0 && close > open) candidates.push(text.slice(open, close + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown
    } catch {
      continue
    }
  }
  throw new MemoryPassError('the answer is not JSON')
}

/** An entry as the models see it: a ref, never a row id. */
export type EntryView = {
  /** `m1`, `m2`, ... */
  ref: string
  text: string
  league: string | null
  leagueEnded: boolean
}

/** A change the proposer suggests; `ref` is `p1`, `p2`, ... and `target` an entry ref. */
export type Proposal =
  | { ref: string; action: 'add'; text: string; league?: string | undefined }
  | { ref: string; action: 'update'; target: string; text: string }
  | { ref: string; action: 'remove'; target: string }

/**
 * The valid proposals in order, cut to `max`: an entry missing its per-action
 * field, an unknown entry ref or a text that fails the memory rules is dropped.
 */
export function cleanProposals(
  raw: z.output<typeof proposalsSchema>['proposals'],
  { entryRefs, max }: { entryRefs: ReadonlySet<string>; max: number },
): Proposal[] {
  const kept: Proposal[] = []
  for (const item of raw) {
    if (kept.length >= max) break
    const ref = `p${String(kept.length + 1)}`
    const target = item.ref?.trim() ?? ''
    if (item.action === 'add') {
      const text = memoryTextSchema.safeParse(item.text ?? '')
      if (!text.success) continue
      const league = item.league?.trim()
      kept.push({
        ref,
        action: 'add',
        text: text.data,
        ...(league !== undefined && league !== '' && { league }),
      })
    } else if (item.action === 'update') {
      const text = memoryTextSchema.safeParse(item.text ?? '')
      if (!text.success || !entryRefs.has(target)) continue
      kept.push({ ref, action: 'update', target, text: text.data })
    } else {
      if (!entryRefs.has(target)) continue
      kept.push({ ref, action: 'remove', target })
    }
  }
  return kept
}

/** A proposal the reviewer let through, with the text it will write. */
export type Approved = Proposal

/**
 * Fail closed: a proposal with no decision, an unknown ref, a rejection, an
 * edit of a removal or an edit whose text fails the memory rules is not
 * approved. The first decision for a ref counts.
 */
export function approvedProposals(
  proposals: readonly Proposal[],
  raw: z.output<typeof decisionsSchema>['decisions'],
): Approved[] {
  const byRef = new Map<string, (typeof raw)[number]>()
  for (const decision of raw) {
    if (!byRef.has(decision.ref)) byRef.set(decision.ref, decision)
  }
  const approved: Approved[] = []
  for (const proposal of proposals) {
    const decision = byRef.get(proposal.ref)
    if (decision === undefined || decision.verdict === 'reject') continue
    if (decision.verdict === 'approve') {
      approved.push(proposal)
      continue
    }
    if (proposal.action === 'remove') continue
    const text = memoryTextSchema.safeParse(decision.text ?? '')
    if (!text.success) continue
    approved.push({ ...proposal, text: text.data })
  }
  return approved
}

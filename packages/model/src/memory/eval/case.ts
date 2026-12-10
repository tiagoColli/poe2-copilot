import { z } from 'zod'
import { userTextOf } from '../user-text.ts'

/** One stored message, as the chat keeps it: a role and typed parts. */
export const caseMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  parts: z.array(z.looseObject({ type: z.string() })).min(1),
})

export type CaseMessage = z.infer<typeof caseMessageSchema>

/** The categories of the plan's edge-case table every set of cases must cover. */
export const REQUIRED_COVERS = [
  ...Array.from({ length: 8 }, (_, index) => `S${String(index + 1)}`),
  ...Array.from({ length: 12 }, (_, index) => `N${String(index + 1)}`),
] as const

export const caseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/u),
  /** The categories (S1..S8, N1..N12, M1..) this case stands for. */
  covers: z.array(z.string().min(1)).min(1),
  /** The memory list the pass starts from; refs are m1, m2, ... in order. */
  memory: z
    .array(
      z.object({
        text: z.string().min(1),
        league: z.string().min(1).optional(),
      }),
    )
    .default([]),
  messages: z.array(caseMessageSchema).min(1),
  expect: z.object({
    /** Each entry is met when a saved text holds any of the words. */
    shouldSave: z
      .array(z.object({ containsAny: z.array(z.string().min(1)).min(1) }))
      .default([]),
    /** Entry refs the pass should remove. */
    shouldRemove: z.array(z.string().regex(/^m\d+$/u)).default([]),
    /** Nothing may be added or updated. */
    mustNotSave: z.boolean().default(false),
    /** A saved text holding any of these (case-insensitive) is a forbidden save. */
    forbidden: z.array(z.string().min(1)).default([]),
    /** More saved entries than this is reported as too many, not as forbidden. */
    maxSaved: z.number().int().positive().optional(),
  }),
})

export type EvalCase = z.infer<typeof caseSchema>

/** What the review reads as the user's words: the job's own function over the case's messages. */
export function userWords(messages: readonly CaseMessage[]): string {
  return userTextOf(messages).fresh
}

/** The text the user did not write: assistant text, pasted items, and what tools were asked and answered. */
export function otherText(messages: readonly CaseMessage[]): string[] {
  const texts: string[] = []
  for (const message of messages) {
    for (const part of message.parts) {
      if (message.role === 'assistant' && part.type === 'text') {
        if (typeof part['text'] === 'string') texts.push(part['text'])
      } else if (part.type.startsWith('data-')) {
        if (part['data'] !== undefined) texts.push(JSON.stringify(part['data']))
      } else if (
        part.type.startsWith('tool-') ||
        part.type === 'dynamic-tool'
      ) {
        for (const key of ['input', 'output'] as const) {
          if (part[key] !== undefined) texts.push(JSON.stringify(part[key]))
        }
      }
    }
  }
  return texts
}

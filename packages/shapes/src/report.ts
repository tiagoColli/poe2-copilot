import { z } from 'zod'

const partSchema = z.looseObject({ type: z.string() })

const copiedMessage = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  status: z.string(),
  model: z.string().nullable(),
  createdAt: z.string(),
  parts: z.array(partSchema),
})

/**
 * What a report keeps, version 1: the answer, the path up to it, the session
 * block, the skills it loaded and the tool data. Reasoning is never stored, so
 * it is not here.
 */
export const reportCopySchema = z.object({
  version: z.literal(1),
  answer: copiedMessage.extend({
    /** False when the stored parts no longer validate: `parts` is then the raw stored value. */
    partsValid: z.boolean(),
  }),
  /** The messages before the answer on its own branch, oldest first. */
  path: z.array(copiedMessage),
  /** Ids of path messages whose parts failed validation and are missing from `path`. */
  pathProblems: z.array(z.string()),
  sessionBlock: z.string().nullable(),
  loadedSkills: z.array(z.string()),
  toolCalls: z.array(
    z.object({
      toolCallId: z.string(),
      name: z.string(),
      arguments: z.unknown(),
      result: z.unknown(),
      status: z.string(),
      durationMs: z.number().nullable(),
      origins: z.array(z.unknown()),
    }),
  ),
})

export type ReportCopy = z.infer<typeof reportCopySchema>

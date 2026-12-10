import { z } from 'zod'

const settingsSchema = z.object({
  /** The model that judges; default: the chat model. */
  EVAL_JUDGE_MODEL: z.string().min(1).optional(),
  /** The run stops after the case that passes this many dollars (chat plus judge). */
  /** Set to 1 to let a red run exit 0 (a baseline while skills are stubs). */
  EVAL_ALLOW_RED: z
    .enum(['0', '1'])
    .default('0')
    .transform(value => value === '1'),
  EVAL_MAX_COST_USD: z.coerce.number().positive().default(2),
})

export type EvalSettings = z.infer<typeof settingsSchema>

/** The eval-only settings. The server never reads them, so they are not in the config schema. */
export function evalSettings(
  env: Record<string, string | undefined>,
): EvalSettings {
  return settingsSchema.parse({
    EVAL_JUDGE_MODEL: env['EVAL_JUDGE_MODEL'] || undefined,
    EVAL_ALLOW_RED: env['EVAL_ALLOW_RED'] || undefined,
    EVAL_MAX_COST_USD: env['EVAL_MAX_COST_USD'] || undefined,
  })
}

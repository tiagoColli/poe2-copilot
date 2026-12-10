import { fillModelCall, modelCallsMissingCost } from '@poe2/db/system'
import { z } from 'zod'
import { defineJob } from './define.ts'

export const fillModelCallCostsJob = defineJob({
  name: 'fill-model-call-costs',
  description:
    "Fills the cost, tokens and provider of model calls that ended without usage (a stopped answer), from OpenRouter's record of the generation.",
  data: z.object({}),
  cron: '*/10 * * * *',
  handler: async (_data, { db, model, logger, run }) => {
    const gaps = await modelCallsMissingCost(db, new Date())
    let filled = 0
    let skipped = 0
    let failed = 0
    let firstError: unknown
    for (const gap of gaps) {
      try {
        const found = await model.lookupGeneration(gap.generationId)
        if (!found.found) {
          skipped += 1
          continue
        }
        await fillModelCall(db, gap.id, {
          cost: found.costUsd,
          cancelled: found.cancelled,
          inputTokens: found.inputTokens,
          outputTokens: found.outputTokens,
          cachedTokens: found.cachedTokens,
          provider: found.provider,
        })
        filled += 1
      } catch (error) {
        failed += 1
        firstError ??= error
        logger.warn(
          { id: gap.id, errorName: error instanceof Error ? error.name : '' },
          'model call cost lookup failed',
        )
      }
    }
    run.count({ fetched: gaps.length, upserted: filled, skipped })
    logger.info(
      { fetched: gaps.length, filled, skipped, failed },
      'model call costs',
    )
    if (gaps.length > 0 && failed === gaps.length) throw firstError
    return { fetched: gaps.length, filled, skipped, failed }
  },
})

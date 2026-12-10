import { and, asc, between, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import { modelCalls } from '../schema/index.ts'

export const COST_FILL_MIN_AGE_MS = 60_000
export const COST_FILL_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const COST_FILL_BATCH = 50

export type CostGap = {
  id: string
  generationId: string
}

/**
 * Calls with a generation id whose cost or provider is still missing, oldest
 * first. A call under a minute old has no record at the provider yet; one
 * over a day old is given up on.
 */
export async function modelCallsMissingCost(
  db: Db,
  now: Date,
  limit: number = COST_FILL_BATCH,
): Promise<CostGap[]> {
  const rows = await db
    .select({ id: modelCalls.id, generationId: modelCalls.generationId })
    .from(modelCalls)
    .where(
      and(
        isNotNull(modelCalls.generationId),
        or(isNull(modelCalls.cost), isNull(modelCalls.provider)),
        between(
          modelCalls.createdAt,
          new Date(now.getTime() - COST_FILL_MAX_AGE_MS),
          new Date(now.getTime() - COST_FILL_MIN_AGE_MS),
        ),
      ),
    )
    .orderBy(asc(modelCalls.createdAt), asc(modelCalls.id))
    .limit(limit)
  return rows.flatMap(row =>
    row.generationId === null
      ? []
      : [{ id: row.id, generationId: row.generationId }],
  )
}

export type CostFill = {
  cost: number
  cancelled: boolean
  inputTokens?: number | undefined
  outputTokens?: number | undefined
  cachedTokens?: number | undefined
  provider?: string | undefined
}

/** Writes what the provider reports into the fields that are still empty; nothing already recorded is changed. */
export async function fillModelCall(
  db: Db,
  id: string,
  fill: CostFill,
): Promise<void> {
  await db
    .update(modelCalls)
    .set({
      cost: sql`coalesce(${modelCalls.cost}, ${fill.cost})`,
      inputTokens: sql`coalesce(${modelCalls.inputTokens}, ${fill.inputTokens ?? null})`,
      outputTokens: sql`coalesce(${modelCalls.outputTokens}, ${fill.outputTokens ?? null})`,
      cachedTokens: sql`coalesce(${modelCalls.cachedTokens}, ${fill.cachedTokens ?? null})`,
      provider: sql`coalesce(${modelCalls.provider}, ${fill.provider ?? null})`,
      ended: sql`coalesce(${modelCalls.ended}, ${fill.cancelled ? 'aborted' : 'other'})`,
    })
    .where(sql`${modelCalls.id} = ${id}`)
}

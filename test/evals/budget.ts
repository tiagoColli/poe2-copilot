export type Budget = {
  /** Adds what a case cost (chat plus judge). */
  add(cost: number): void
  /** A call reported no cost: the total is a lower bound, so the ceiling cannot be enforced and the run stops after this case (fail closed). */
  markUnknown(): void
  hasUnknown(): boolean
  /** True once the total has passed the ceiling or a cost was unknown: the next case must not run. */
  exhausted(): boolean
  total(): number
  ceiling: number
}

/** A cost ceiling for one run (R12). */
export function createBudget(maxUsd: number): Budget {
  let spent = 0
  let unknown = false
  return {
    add: cost => {
      spent += cost
    },
    markUnknown: () => {
      unknown = true
    },
    hasUnknown: () => unknown,
    exhausted: () => unknown || spent > maxUsd,
    total: () => spent,
    ceiling: maxUsd,
  }
}

export const NOT_RUN_CEILING = 'not run: cost ceiling'
export const NOT_RUN_UNKNOWN_COST = 'not run: a call had no reported cost'

/** Why the next case is not run. */
export function stopReason(budget: Budget): string {
  return budget.hasUnknown() ? NOT_RUN_UNKNOWN_COST : NOT_RUN_CEILING
}

/**
 * Runs the cases in order, each costing what `run` returns, and stops once the
 * ceiling is passed; the rest are listed as not run.
 */
export async function runWithin<T extends { id: string }>(
  budget: Budget,
  cases: readonly T[],
  run: (item: T) => Promise<number>,
): Promise<{ notRun: { id: string; reason: string }[] }> {
  const notRun: { id: string; reason: string }[] = []
  for (const item of cases) {
    if (budget.exhausted()) {
      notRun.push({ id: item.id, reason: stopReason(budget) })
      continue
    }
    budget.add(await run(item))
  }
  return { notRun }
}

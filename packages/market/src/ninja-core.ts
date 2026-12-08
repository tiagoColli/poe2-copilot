import type { OverviewCore } from '@poe2/sources'

function usable(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

/**
 * How many units of `currency` one unit of the overview's primary currency
 * is worth, or `undefined` when the core does not say.
 */
export function perPrimary(
  core: OverviewCore,
  currency: string,
): number | undefined {
  if (core.primary === currency) return 1
  return Object.hasOwn(core.rates, currency)
    ? usable(core.rates[currency])
    : undefined
}

/** Exalted per divine in this overview's own core, or `undefined`. */
export function divExOf(core: OverviewCore): number | undefined {
  const exalted = perPrimary(core, 'exalted')
  const divine = perPrimary(core, 'divine')
  return exalted === undefined || divine === undefined
    ? undefined
    : exalted / divine
}

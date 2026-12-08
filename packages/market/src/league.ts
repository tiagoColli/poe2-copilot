export type NinjaLeague = { readonly id: string; readonly name: string }

export type LeagueNames = {
  league: NinjaLeague
  /** poe2scout and GGG are matched on poe.ninja's `name`; `null` when poe2scout does not list it. */
  names: {
    'poe-ninja': NinjaLeague
    poe2scout: string | null
    ggg: string
  }
}

export class UnknownLeagueError extends Error {
  override name = 'UnknownLeagueError'
  readonly requested: string | undefined
  readonly validNames: readonly string[]

  constructor(requested: string | undefined, validNames: readonly string[]) {
    super(
      requested === undefined
        ? 'poe.ninja lists no league'
        : `unknown league "${requested}"; poe.ninja lists: ${validNames.join(', ')}`,
    )
    this.requested = requested
    this.validNames = validNames
  }
}

/**
 * poe.ninja's first league, or the one `named` (its name, then its id, exact
 * match). poe.ninja's list decides, so a league it lacks is unknown.
 */
export function resolveLeague(input: {
  ninja: readonly NinjaLeague[]
  scout?: readonly { name: string }[] | undefined
  named?: string | undefined
}): LeagueNames {
  const { ninja, scout, named } = input
  const league =
    named === undefined
      ? ninja[0]
      : (ninja.find(each => each.name === named) ??
        ninja.find(each => each.id === named))
  if (league === undefined) {
    throw new UnknownLeagueError(
      named,
      ninja.map(each => each.name),
    )
  }
  const scoutName = scout?.find(each => each.name === league.name)?.name
  return {
    league,
    names: {
      'poe-ninja': league,
      poe2scout: scoutName ?? null,
      ggg: league.name,
    },
  }
}

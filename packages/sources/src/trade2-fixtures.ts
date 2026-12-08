type TradeLeague = { id: string; realm: string }

function isTemporaryLeague(league: TradeLeague): boolean {
  return (
    league.realm === 'poe2' &&
    league.id !== 'Standard' &&
    league.id !== 'Hardcore' &&
    !league.id.startsWith('HC ') &&
    !league.id.startsWith('SSF')
  )
}

/**
 * The first poe2 league that is not a permanent, hardcore or SSF one; between
 * leagues, when none is listed, Standard.
 */
export function trade2RecordLeague(leagues: readonly TradeLeague[]): string {
  const league =
    leagues.find(isTemporaryLeague) ??
    leagues.find(l => l.realm === 'poe2' && l.id === 'Standard')
  if (league === undefined) throw new Error('no trade2 league to record on')
  return league.id
}

/**
 * Moves the league named by `override` to the front of a recorded trade2
 * league list, so the record rule and a replay both pick it. Runs at record
 * time only. Nothing or `''` leaves the body as it is.
 */
export function pinRecordLeague(
  body: Buffer,
  override: string | undefined,
): Buffer {
  if (override === undefined || override === '') return body
  const parsed = JSON.parse(body.toString('utf8')) as {
    result: TradeLeague[]
  }
  const chosen = parsed.result.find(league => league.id === override)
  if (chosen === undefined || !isTemporaryLeague(chosen)) {
    throw new Error(
      `${override} is not a temporary poe2 league in the trade2 league list`,
    )
  }
  const result = [chosen, ...parsed.result.filter(league => league !== chosen)]
  return Buffer.from(JSON.stringify({ ...parsed, result }))
}

export function firstHashes(
  hashes: readonly string[],
  count: number,
): string[] {
  if (hashes.length === 0) throw new Error('the search returned no results')
  return hashes.slice(0, count)
}

/** Rare rings by category: many mod kinds, and no base name a patch may change. */
export const TRADE2_FIXTURE_SEARCH = {
  query: {
    status: { option: 'securable' as const },
    filters: {
      type_filters: {
        filters: {
          category: { option: 'accessory.ring' },
          rarity: { option: 'rare' },
        },
      },
    },
  },
  sort: { price: 'asc' },
}

type FetchedBody = {
  result: ({
    listing?: Record<string, unknown> & {
      account?: Record<string, unknown> & { name?: unknown }
    }
  } | null)[]
}

/**
 * Drops what could identify a seller or carries a whisper, and replaces each
 * account name with `SellerN#000N` by order of first appearance.
 */
export function scrubTrade2Fetch(body: Buffer): Buffer {
  const parsed = JSON.parse(body.toString('utf8')) as FetchedBody
  const names = new Map<string, string>()
  for (const result of parsed.result) {
    const listing = result?.listing
    if (listing === undefined) continue
    delete listing.whisper
    delete listing.whisper_token
    delete listing.stash
    const { account } = listing
    if (account === undefined) continue
    delete account.lastCharacterName
    if (typeof account.name === 'string') {
      let alias = names.get(account.name)
      if (alias === undefined) {
        const n = names.size + 1
        alias = `Seller${String(n)}#${String(n).padStart(4, '0')}`
        names.set(account.name, alias)
      }
      account.name = alias
    }
  }
  return Buffer.from(JSON.stringify(parsed))
}

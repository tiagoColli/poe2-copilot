import type { Listing, ListingMod, SellerStatus } from '@poe2/core'
import {
  modArrays,
  modList,
  type Trade2FetchResult,
  type Trade2Mod,
} from './trade2.ts'

const MOD_SOURCES: ReadonlySet<string> = new Set([
  'explicit',
  'implicit',
  'rune',
  'enchant',
  'desecrated',
  'fractured',
  'crafted',
])

type Online = Trade2FetchResult['listing']['account']['online']

export function sellerStatus(online: Online): SellerStatus {
  if (online === null || online === false) return 'offline'
  return online.status === 'afk' ? 'afk' : 'online'
}

/** `[A|B]` becomes `B`, `[A]` becomes `A`. */
export function modText(description: string): string {
  return description
    .replace(/\[([^\]|]*)\|([^\]]*)\]/g, '$2')
    .replace(/\[([^\]|]*)\]/g, '$1')
}

export function statIdOf(hash: string | undefined): string | null {
  if (hash === undefined) return null
  return hash.startsWith('stat.') ? hash.slice('stat.'.length) : hash
}

function toMod(mod: Trade2Mod): ListingMod {
  return {
    source: MOD_SOURCES.has(mod.domain)
      ? (mod.domain as ListingMod['source'])
      : 'other',
    domain: mod.domain,
    statId: statIdOf(mod.hash),
    text: modText(mod.description),
  }
}

export function toListing(result: Trade2FetchResult): Listing {
  const { listing, item } = result
  const { price, fee } = listing
  return {
    id: result.id,
    price:
      price === null || price === undefined
        ? null
        : { amount: price.amount, currency: price.currency },
    seller: {
      account: listing.account.name,
      status: sellerStatus(listing.account.online),
    },
    indexedAt: new Date(listing.indexed),
    method: listing.method,
    mods: modArrays(item).flatMap(([, list]) => modList.parse(list).map(toMod)),
    ...(typeof fee === 'number' && Number.isFinite(fee) ? { fee } : {}),
  }
}

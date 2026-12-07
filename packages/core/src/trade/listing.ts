export type SellerStatus = 'online' | 'afk' | 'offline'

export interface ListingPrice {
  /** As listed; can be fractional (0.5 divine). */
  readonly amount: number
  /** trade2 currency id: 'exalted', 'divine', 'chaos', … */
  readonly currency: string
}

export interface Listing {
  /** trade2 result hash. */
  readonly id: string
  /** null: unpriced or note-only listing. */
  readonly price: ListingPrice | null
  readonly seller: {
    /** 'Name#1234', the one-per-seller key. */
    readonly account: string
    /** listing.account.online: null is offline, status 'afk' is afk. */
    readonly status: SellerStatus
  }
  /** listing.indexed (ISO 8601). */
  readonly indexedAt: Date
  /** As the site returns it ('psapi' seen so far). */
  readonly method: string
  /** Gold fee, as returned. */
  readonly fee?: number
}

export interface ListingSearch {
  /** The search's `total`. */
  readonly total: number
  /** The status the search ran with. */
  readonly instantBuyout: boolean
  readonly listings: readonly Listing[]
}

/** Exalted value of one unit, keyed by trade2 currency id. */
export type CurrencyRates = Readonly<Record<string, number>>

import type { Db } from './client.ts'
import {
  refTradeFilters,
  refTradeItems,
  refTradeStatic,
  refTradeStats,
} from './schema/index.ts'

/** The trade site's own fields of a record, plus any it adds later. */
type Open<T> = T & Record<string, unknown>

export type TradeGroup = { id: string; label?: string | null | undefined }

export type TradeFilterGroup = {
  id: string
  title?: string | undefined
  hidden: boolean
}

export type TradeStatEntry = Open<{ id: string; text: string; type: string }>

export type TradeItemEntry = Open<{
  type: string
  text?: string | undefined
  name?: string | undefined
  disc?: string | undefined
  flags?: Record<string, unknown> | undefined
}>

export type TradeStaticEntry = Open<{
  id: string
  text: string
  image?: string | undefined
}>

export type TradeFilterEntry = Open<{ id: string; text?: string | undefined }>

/** What a trade2 reference row keeps in `data`: the group the entry came in and the entry itself. */
export type TradeRowData<E, G = TradeGroup> = { group: G; entry: E }

export type TradeStat = {
  statId: string
  text: string
} & TradeRowData<TradeStatEntry>

export type TradeItem = {
  type: string
  name: string
  disc: string
} & TradeRowData<TradeItemEntry>

export type TradeStatic = { staticId: string } & TradeRowData<TradeStaticEntry>

export type TradeFilter = { filterId: string } & TradeRowData<
  TradeFilterEntry,
  TradeFilterGroup
>

/** Every current stat, ordered by stat id and text. */
export async function tradeStats(db: Db): Promise<TradeStat[]> {
  const rows = await db
    .select()
    .from(refTradeStats)
    .orderBy(refTradeStats.statId, refTradeStats.text)
  return rows.map(({ statId, text, data }) => ({
    statId,
    text,
    ...(data as TradeRowData<TradeStatEntry>),
  }))
}

/** Every current item base and unique, ordered by type, name and disc. */
export async function tradeItems(db: Db): Promise<TradeItem[]> {
  const rows = await db
    .select()
    .from(refTradeItems)
    .orderBy(refTradeItems.type, refTradeItems.name, refTradeItems.disc)
  return rows.map(({ type, name, disc, data }) => ({
    type,
    name,
    disc,
    ...(data as TradeRowData<TradeItemEntry>),
  }))
}

/** Every current static entry (currency and the like), ordered by id. */
export async function tradeStatic(db: Db): Promise<TradeStatic[]> {
  const rows = await db
    .select()
    .from(refTradeStatic)
    .orderBy(refTradeStatic.staticId)
  return rows.map(({ staticId, data }) => ({
    staticId,
    ...(data as TradeRowData<TradeStaticEntry>),
  }))
}

/** Every current search filter, ordered by id. */
export async function tradeFilters(db: Db): Promise<TradeFilter[]> {
  const rows = await db
    .select()
    .from(refTradeFilters)
    .orderBy(refTradeFilters.filterId)
  return rows.map(({ filterId, data }) => ({
    filterId,
    ...(data as TradeRowData<TradeFilterEntry, TradeFilterGroup>),
  }))
}

import {
  buildStatBridge,
  modValueFit,
  type BridgeMethod,
  type BridgeTranslation,
  type Logger,
  type ModStat,
  type StatBridgeReport,
  type StatBridgeRow,
  type StatRange,
  type StatValueHandler,
  type StatVariant,
  type TradeGroupCounts,
  type UnmatchedReason,
} from '@poe2/core'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { modsForBase, type BaseMod } from './mods-for-base.ts'
import { chunk } from './reference.ts'
import { refBaseItems } from './schema/ref-base-items.ts'
import { refStatTranslations } from './schema/ref-stat-translations.ts'
import { refStatValueHandlers } from './schema/ref-stat-value-handlers.ts'
import { refTradeStats } from './schema/ref-trade-stats.ts'
import { statBridge } from './schema/stat-bridge.ts'

const insertChunkSize = 1000

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === 'string')
    : []
}

function translationOf(statIds: string, data: unknown): BridgeTranslation {
  const record = isRecord(data) ? data : {}
  const english = record['English']
  const links = record['trade_stats']
  return {
    statIds,
    ids: strings(record['ids']),
    English: Array.isArray(english) ? (english as StatVariant[]) : [],
    tradeStats: Array.isArray(links)
      ? links.flatMap(link =>
          isRecord(link) && typeof link['id'] === 'string'
            ? [{ id: link['id'] }]
            : [],
        )
      : [],
  }
}

function modStatsOf(mod: unknown): ModStat[] {
  const stats = isRecord(mod) ? mod['stats'] : undefined
  if (!Array.isArray(stats)) return []
  return stats.flatMap(stat =>
    isRecord(stat) &&
    typeof stat['id'] === 'string' &&
    typeof stat['min'] === 'number' &&
    typeof stat['max'] === 'number'
      ? [{ id: stat['id'], min: stat['min'], max: stat['max'] }]
      : [],
  )
}

type Row = StatBridgeRow

function keyOf(row: Row): string {
  return JSON.stringify([row.tradeStatId, row.repoeStatIds])
}

function contentOf(row: Row): string {
  return JSON.stringify([
    row.tradeGroup,
    row.method,
    row.reason,
    row.tradeTexts,
    row.repoeText,
  ])
}

export type RebuildStatBridgeResult =
  | {
      status: 'rebuilt'
      rows: number
      inserted: number
      deleted: number
      unchanged: number
      report: StatBridgeReport
    }
  | { status: 'skipped'; reason: 'no-stat-translations' | 'no-trade-stats' }

export const STAT_BRIDGE_LOCK = sql`hashtextextended('stat_bridge', 0)`

/**
 * Rebuilds `stat_bridge` from `ref_stat_translations`, `ref_trade_stats`
 * and the stats of `ref_mods` (rule: `buildStatBridge`), in one
 * transaction that takes its lock before reading, so two rebuilds run one
 * after the other and the second reads what the first import committed.
 * Rows that did not change are not written; a changed row counts as one
 * deleted and one inserted. With no stat translations or no trade stats the
 * table is left as it is.
 */
export async function rebuildStatBridge(
  db: Db,
): Promise<RebuildStatBridgeResult> {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${STAT_BRIDGE_LOCK})`)
    const translationRows = await tx
      .select({
        statIds: refStatTranslations.statIds,
        data: refStatTranslations.data,
      })
      .from(refStatTranslations)
    if (translationRows.length === 0) {
      return { status: 'skipped', reason: 'no-stat-translations' }
    }
    const tradeStats = await tx
      .select({
        statId: refTradeStats.statId,
        text: refTradeStats.text,
        group: sql<string>`${refTradeStats.data}->'group'->>'id'`,
      })
      .from(refTradeStats)
    if (tradeStats.length === 0) {
      return { status: 'skipped', reason: 'no-trade-stats' }
    }
    const modStats = await tx.execute<{ statId: string; domain: string }>(
      sql`select distinct stat->>'id' as "statId", coalesce(m.data->>'domain', '') as "domain"
          from ref_mods m cross join lateral jsonb_array_elements(
            case when jsonb_typeof(m.data->'stats') = 'array' then m.data->'stats' else '[]'::jsonb end
          ) stat
          where jsonb_typeof(stat->'id') = 'string'`,
    )
    const { rows, report } = buildStatBridge({
      translations: translationRows.map(row =>
        translationOf(row.statIds, row.data),
      ),
      tradeStats,
      modStats: modStats.rows,
    })

    const current = await tx.select().from(statBridge)
    const wanted = new Map(rows.map(row => [keyOf(row), row]))
    const stale: string[] = []
    const kept = new Set<string>()
    for (const row of current) {
      const key = keyOf(row)
      const next = wanted.get(key)
      if (next !== undefined && contentOf(next) === contentOf(row)) {
        kept.add(key)
      } else {
        stale.push(row.id)
      }
    }
    for (const part of chunk(stale, insertChunkSize)) {
      await tx
        .delete(statBridge)
        .where(sql`${statBridge.id} = any(${sql.param(part)}::uuid[])`)
    }
    const fresh = rows.filter(row => !kept.has(keyOf(row)))
    for (const part of chunk(fresh, insertChunkSize)) {
      await tx.insert(statBridge).values(part)
    }
    return {
      status: 'rebuilt',
      rows: rows.length,
      inserted: fresh.length,
      deleted: stale.length,
      unchanged: kept.size,
      report,
    }
  })
}

export type StoredBridgeReport = {
  trade: Record<string, TradeGroupCounts>
  repoeUnmatched: number
}

/** Counts per trade2 group, and the RePoE stats left unmatched, as `stat_bridge` holds them now. */
export async function statBridgeReport(db: Db): Promise<StoredBridgeReport> {
  const groups = await db
    .select({
      group: sql<string>`${statBridge.tradeGroup}`,
      ids: sql<number>`count(distinct ${statBridge.tradeStatId})::int`,
      matched: sql<number>`count(distinct ${statBridge.tradeStatId}) filter (where ${statBridge.method} is not null)::int`,
      unmatched: sql<number>`count(distinct ${statBridge.tradeStatId}) filter (where ${statBridge.method} is null)::int`,
      listed: sql<number>`count(distinct ${statBridge.tradeStatId}) filter (where ${statBridge.method} = 'listed')::int`,
      hash: sql<number>`count(distinct ${statBridge.tradeStatId}) filter (where ${statBridge.method} = 'hash')::int`,
      text: sql<number>`count(distinct ${statBridge.tradeStatId}) filter (where ${statBridge.method} = 'text')::int`,
    })
    .from(statBridge)
    .where(isNotNull(statBridge.tradeStatId))
    .groupBy(statBridge.tradeGroup)
    .orderBy(statBridge.tradeGroup)
  const [repoe] = await db
    .select({ unmatched: sql<number>`count(*)::int` })
    .from(statBridge)
    .where(sql`${statBridge.tradeStatId} is null`)
  return {
    trade: Object.fromEntries(
      groups.map(({ group, ...counts }) => [
        group,
        { ...counts, rate: counts.matched / counts.ids },
      ]),
    ),
    repoeUnmatched: repoe?.unmatched ?? 0,
  }
}

export type BridgedModsQuery = {
  tradeStatId: string
  /** The numbers of the trade text, in order. */
  values?: readonly number[]
  base?: { id: string } | { name: string }
}

export type BridgedStat = {
  repoeStatIds: string
  method: BridgeMethod
  text: string | null
}

export type BridgedMod = BaseMod & {
  statIds: string[]
  fit: boolean | null
  ranges: StatRange[]
}

export type BridgedMods = {
  tradeStatId: string
  status: 'matched' | 'unmatched' | 'unknown'
  reason: UnmatchedReason | null
  tradeTexts: string[]
  stats: BridgedStat[]
  base: { baseId: string; name: string | null } | null
  mods: BridgedMod[]
  /**
   * `none` without values; `checked` when every mod returned was compared
   * with them; `partly` when some mod could not be (its `fit` is null).
   */
  valueCheck: 'none' | 'checked' | 'partly'
  problem?: string
}

async function resolveBase(
  db: Db,
  base: { id: string } | { name: string },
): Promise<{ baseId: string } | { problem: string }> {
  if ('id' in base) return { baseId: base.id }
  const found = await db
    .select({ baseId: refBaseItems.baseId })
    .from(refBaseItems)
    .where(
      and(
        sql`${refBaseItems.data}->>'name' = ${base.name}`,
        sql`${refBaseItems.data}->>'domain' = 'item'`,
      ),
    )
    .orderBy(refBaseItems.baseId)
  const [only, ...more] = found
  if (only === undefined)
    return { problem: `no item base is named ${base.name}` }
  if (more.length > 0) {
    return {
      problem: `${String(found.length)} item bases are named ${base.name}`,
    }
  }
  return only
}

function combineFits(fits: readonly (boolean | null)[]): boolean | null {
  if (fits.includes(true)) return true
  return fits.includes(false) ? false : null
}

/**
 * For a trade2 stat id (as a parsed item's mod gives it), the RePoE stats it
 * is bridged to and, when the base is known, the mods on that base that
 * carry them, each with its tier. Values given drop the mods whose range
 * cannot hold them (`modValueFit`); touching ranges keep both tiers, and a
 * mod that cannot be compared is kept and counted in `valueCheck`. A base
 * name must name exactly one item base. Nothing is picked when several
 * answers fit.
 */
export async function bridgedMods(
  db: Db,
  query: BridgedModsQuery,
  { log }: { log: Logger },
): Promise<BridgedMods> {
  const rows = await db
    .select()
    .from(statBridge)
    .where(eq(statBridge.tradeStatId, query.tradeStatId))
    .orderBy(statBridge.repoeStatIds)
  const tradeTexts = rows[0]?.tradeTexts ?? []
  const empty = {
    tradeStatId: query.tradeStatId,
    tradeTexts,
    stats: [],
    base: null,
    mods: [],
    valueCheck: 'none' as const,
  }
  if (rows.length === 0) return { ...empty, status: 'unknown', reason: null }
  const links = rows.flatMap(row =>
    row.method !== null && row.repoeStatIds !== null
      ? [
          {
            repoeStatIds: row.repoeStatIds,
            method: row.method,
            text: row.repoeText,
          },
        ]
      : [],
  )
  if (links.length === 0) {
    return { ...empty, status: 'unmatched', reason: rows[0]?.reason ?? null }
  }
  const matched = {
    ...empty,
    status: 'matched' as const,
    reason: null,
    stats: links,
  }
  if (query.base === undefined) return matched

  const resolved = await resolveBase(db, query.base)
  if ('problem' in resolved) return { ...matched, problem: resolved.problem }
  const forBase = await modsForBase(db, resolved.baseId, { log })
  const [baseRow] = await db
    .select({ name: sql<string | null>`${refBaseItems.data}->>'name'` })
    .from(refBaseItems)
    .where(eq(refBaseItems.baseId, resolved.baseId))
  const base = { baseId: resolved.baseId, name: baseRow?.name ?? null }
  if (forBase === undefined) {
    return { ...matched, problem: `no base ${resolved.baseId}` }
  }
  if (forBase.problem !== undefined) {
    return { ...matched, base, problem: forBase.problem }
  }

  const translations = await db
    .select({
      statIds: refStatTranslations.statIds,
      data: refStatTranslations.data,
    })
    .from(refStatTranslations)
    .where(
      inArray(
        refStatTranslations.statIds,
        links.map(link => link.repoeStatIds),
      ),
    )
  const byKey = new Map(
    translations.map(row => [
      row.statIds,
      translationOf(row.statIds, row.data),
    ]),
  )
  const values = query.values ?? []
  const handlers = await valueHandlers(db)

  const mods: BridgedMod[] = []
  for (const baseMod of forBase.mods) {
    const modStats = modStatsOf(baseMod.mod)
    const statIds = new Set<string>()
    const fits: (boolean | null)[] = []
    const ranges: StatRange[] = []
    for (const link of links) {
      const translation = byKey.get(link.repoeStatIds)
      const ids = translation?.ids ?? link.repoeStatIds.split(',')
      const carried = modStats.filter(stat => ids.includes(stat.id))
      if (carried.length === 0) continue
      for (const stat of carried) statIds.add(stat.id)
      if (translation === undefined) {
        fits.push(null)
        continue
      }
      const result = modValueFit({
        translation,
        tradeTexts,
        modStats,
        values,
        handlers,
      })
      fits.push(result.fit)
      ranges.push(...result.ranges)
    }
    if (statIds.size === 0) continue
    const fit = combineFits(fits)
    if (fit === false) continue
    mods.push({ ...baseMod, statIds: [...statIds], fit, ranges })
  }
  const valueCheck =
    values.length === 0
      ? ('none' as const)
      : mods.every(each => each.fit !== null)
        ? ('checked' as const)
        : ('partly' as const)
  return { ...matched, base, mods, valueCheck }
}

async function valueHandlers(
  db: Db,
): Promise<Record<string, StatValueHandler>> {
  const rows = await db
    .select({
      handler: refStatValueHandlers.handler,
      data: refStatValueHandlers.data,
    })
    .from(refStatValueHandlers)
  return Object.fromEntries(
    rows.map(row => [row.handler, row.data as StatValueHandler]),
  )
}

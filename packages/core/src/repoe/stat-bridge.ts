import {
  applyHandlers,
  formatNumber,
  stripMarkup,
  translationIndex,
  type ModStat,
  type StatTranslation,
  type StatValueHandler,
} from './render-mod.ts'

export type BridgeMethod = 'listed' | 'hash' | 'text'

export type UnmatchedReason = 'no-match' | 'ambiguous-text'

/** A RePoE stat translation row: its key, stat ids, variants and the trade ids it lists. */
export type BridgeTranslation = StatTranslation & {
  statIds: string
  tradeStats: readonly { id: string }[]
}

/** One trade2 stat entry: an id with two wordings comes twice. */
export type BridgeTradeStat = { statId: string; text: string; group: string }

/** A stat a RePoE mod uses, with the mod's domain. */
export type BridgeModStat = { statId: string; domain: string }

export type StatBridgeInput = {
  translations: readonly BridgeTranslation[]
  tradeStats: readonly BridgeTradeStat[]
  modStats: readonly BridgeModStat[]
}

/**
 * A link (both sides and a method) or an unmatched stat (one side and a
 * reason). Texts are kept on every side present.
 */
export type StatBridgeRow = {
  tradeStatId: string | null
  tradeGroup: string | null
  repoeStatIds: string | null
  method: BridgeMethod | null
  reason: UnmatchedReason | null
  tradeTexts: string[] | null
  repoeText: string | null
}

export type TradeGroupCounts = {
  ids: number
  matched: number
  unmatched: number
  listed: number
  hash: number
  text: number
  /** `matched / ids`, from 0 to 1. */
  rate: number
}

export type StatBridgeReport = {
  trade: Record<string, TradeGroupCounts>
  repoe: {
    rows: number
    matched: number
    unmatched: number
    withoutText: number
    byDomain: Record<string, { rows: number; matched: number }>
  }
}

export type StatBridge = { rows: StatBridgeRow[]; report: StatBridgeReport }

/** A variant's text as trade2 writes it: markup shown as its display text, each value as `#`. */
export function bridgeTemplate(variant: string): string {
  return stripMarkup(variant).replace(/\{\d+\}/g, '#')
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function suffixOf(tradeStatId: string): string {
  const dot = tradeStatId.indexOf('.')
  return dot === -1 ? tradeStatId : tradeStatId.slice(dot + 1)
}

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const found = map.get(key)
  if (found === undefined) map.set(key, new Set([value]))
  else found.add(value)
}

type TradeId = { group: string; texts: string[] }

function tradeIds(stats: readonly BridgeTradeStat[]): Map<string, TradeId> {
  const ids = new Map<string, TradeId>()
  for (const { statId, text, group } of stats) {
    const found = ids.get(statId)
    if (found === undefined) ids.set(statId, { group, texts: [text] })
    else if (!found.texts.includes(text)) found.texts.push(text)
  }
  for (const id of ids.values()) id.texts.sort(compareText)
  return ids
}

type Match =
  | { method: BridgeMethod; rows: Set<string> }
  | { method: null; reason: UnmatchedReason }

function textMatch(
  id: TradeId,
  templates: ReadonlyMap<string, ReadonlySet<string>>,
  holders: ReadonlyMap<string, ReadonlySet<string>>,
): Match {
  const rows = new Set<string>()
  let ambiguous = false
  for (const text of id.texts) {
    const found = templates.get(text)
    if (found === undefined) continue
    const held = holders.get(`${id.group}\u0000${text}`)?.size ?? 0
    if (found.size > 1 || held > 1) ambiguous = true
    else for (const row of found) rows.add(row)
  }
  if (ambiguous || rows.size > 1) {
    return { method: null, reason: 'ambiguous-text' }
  }
  return rows.size === 1
    ? { method: 'text', rows }
    : { method: null, reason: 'no-match' }
}

/**
 * Links RePoE stat translation rows to trade2 stat ids. For each trade id, in
 * order:
 *
 * 1. `listed`: the rows whose `trade_stats` list this exact id.
 * 2. `hash`: no row lists it, but rows list the same id after its group
 *    prefix (option included: `stat_3831171903|9`) in another group.
 * 3. `text`: neither; one of its texts equals the `bridgeTemplate` of a
 *    variant of exactly one row, and no other trade id of its group has
 *    that text.
 *
 * Anything else is unmatched: `ambiguous-text` when a text equals the
 * template of several rows or is shared inside its group, `no-match`
 * otherwise. On the RePoE side, every row a mod's stat resolves to (the row
 * `renderMod` uses) that no trade id links to is unmatched with its first
 * variant's template. Nothing is guessed: no prefix or suffix is removed
 * from a text.
 */
export function buildStatBridge(input: StatBridgeInput): StatBridge {
  const ids = tradeIds(input.tradeStats)
  const listedBy = new Map<string, Set<string>>()
  const bySuffix = new Map<string, Set<string>>()
  const templates = new Map<string, Set<string>>()
  const repoeTexts = new Map<string, string | null>()
  for (const translation of input.translations) {
    const first = translation.English[0]
    repoeTexts.set(
      translation.statIds,
      first === undefined ? null : bridgeTemplate(first.string),
    )
    for (const variant of translation.English) {
      addTo(templates, bridgeTemplate(variant.string), translation.statIds)
    }
    for (const { id } of translation.tradeStats) {
      addTo(listedBy, id, translation.statIds)
      addTo(bySuffix, suffixOf(id), translation.statIds)
    }
  }
  const holders = new Map<string, Set<string>>()
  for (const [statId, { group, texts }] of ids) {
    for (const text of texts) addTo(holders, `${group}\u0000${text}`, statId)
  }

  const rows: StatBridgeRow[] = []
  const trade: Record<string, TradeGroupCounts> = {}
  const linked = new Set<string>()
  for (const [statId, id] of ids) {
    const listed = listedBy.get(statId)
    const hashed = bySuffix.get(suffixOf(statId))
    const match: Match =
      listed !== undefined
        ? { method: 'listed', rows: listed }
        : hashed !== undefined
          ? { method: 'hash', rows: hashed }
          : textMatch(id, templates, holders)
    const counts = (trade[id.group] ??= {
      ids: 0,
      matched: 0,
      unmatched: 0,
      listed: 0,
      hash: 0,
      text: 0,
      rate: 0,
    })
    counts.ids += 1
    const side = {
      tradeStatId: statId,
      tradeGroup: id.group,
      tradeTexts: id.texts,
    }
    if (match.method === null) {
      counts.unmatched += 1
      rows.push({
        ...side,
        repoeStatIds: null,
        method: null,
        reason: match.reason,
        repoeText: null,
      })
      continue
    }
    counts.matched += 1
    counts[match.method] += 1
    for (const statIds of match.rows) {
      linked.add(statIds)
      rows.push({
        ...side,
        repoeStatIds: statIds,
        method: match.method,
        reason: null,
        repoeText: repoeTexts.get(statIds) ?? null,
      })
    }
  }

  const index = translationIndex(input.translations)
  const universe = new Set<string>()
  const withoutText = new Set<string>()
  const byDomainRows = new Map<string, Set<string>>()
  for (const { statId, domain } of input.modStats) {
    const translation = index.get(statId) as BridgeTranslation | undefined
    if (translation === undefined) {
      withoutText.add(statId)
      continue
    }
    universe.add(translation.statIds)
    addTo(byDomainRows, domain, translation.statIds)
  }
  for (const statIds of universe) {
    if (linked.has(statIds)) continue
    rows.push({
      tradeStatId: null,
      tradeGroup: null,
      repoeStatIds: statIds,
      method: null,
      reason: 'no-match',
      tradeTexts: null,
      repoeText: repoeTexts.get(statIds) ?? null,
    })
  }
  rows.sort(
    (a, b) =>
      compareText(a.tradeStatId ?? '', b.tradeStatId ?? '') ||
      compareText(a.repoeStatIds ?? '', b.repoeStatIds ?? ''),
  )

  for (const counts of Object.values(trade)) {
    counts.rate = counts.matched / counts.ids
  }
  const matched = [...universe].filter(statIds => linked.has(statIds)).length
  const byDomain: StatBridgeReport['repoe']['byDomain'] = {}
  for (const [domain, set] of [...byDomainRows].sort(([a], [b]) =>
    compareText(a, b),
  )) {
    byDomain[domain] = {
      rows: set.size,
      matched: [...set].filter(statIds => linked.has(statIds)).length,
    }
  }
  return {
    rows,
    report: {
      trade: Object.fromEntries(
        Object.entries(trade).sort(([a], [b]) => compareText(a, b)),
      ),
      repoe: {
        rows: universe.size,
        matched,
        unmatched: universe.size - matched,
        withoutText: withoutText.size,
        byDomain,
      },
    },
  }
}

export type StatRange = { statId: string; min: number; max: number }

export type ModValueFit = { fit: boolean | null; ranges: StatRange[] }

export type ModValueFitInput = {
  translation: StatTranslation
  tradeTexts: readonly string[]
  modStats: readonly ModStat[]
  values: readonly number[]
  handlers: Readonly<Record<string, StatValueHandler>>
}

const VALUE_TOLERANCE = 1e-9

/**
 * Whether trade2 values fit a mod's stat ranges. The values are the numbers
 * of the trade text in order (`Adds # to #` takes two). Ranges are shown in
 * the units of the variant whose template equals the trade text, so a
 * `reduced` line, which trade2 writes as a negative `increased`, compares
 * with the raw negative value, and bounds are rounded as the game shows
 * them. `fit` is null when no variant equals the text, a handler is
 * unknown, or no value could be checked (a value that is not a finite
 * number is not checked).
 */
export function modValueFit(input: ModValueFitInput): ModValueFit {
  const { translation, tradeTexts, modStats, values, handlers } = input
  const variant = translation.English.find(candidate =>
    tradeTexts.includes(bridgeTemplate(candidate.string)),
  )
  if (variant === undefined) return { fit: null, ranges: [] }
  const placeholders = [...variant.string.matchAll(/\{(\d+)\}/g)].map(match =>
    Number(match[1]),
  )
  const ranges: StatRange[] = []
  let checked = false
  let fit = true
  for (const [position, index] of placeholders.entries()) {
    const statId = translation.ids[index]
    const stat = modStats.find(each => each.id === statId)
    if (statId === undefined || stat === undefined) continue
    const missing = new Set<string>()
    const handled = applyHandlers(
      [stat.min, stat.max],
      variant.index_handlers[index] ?? [],
      handlers,
      missing,
    )
    if (missing.size > 0) return { fit: null, ranges: [] }
    const [min, max] = handled.range
      .map(bound =>
        Number(formatNumber(bound, handled.precision, handled.fixed)),
      )
      .sort((a, b) => a - b) as [number, number]
    ranges.push({ statId, min, max })
    const value = values[position]
    if (value === undefined || !Number.isFinite(value)) continue
    checked = true
    if (value < min - VALUE_TOLERANCE || value > max + VALUE_TOLERANCE) {
      fit = false
    }
  }
  return { fit: checked ? fit : null, ranges }
}

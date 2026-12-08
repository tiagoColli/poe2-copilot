import { DIVINE_PATH, EXALTED_PATH } from '../rates.ts'
import {
  PIN_FRAGMENT_IDS,
  PIN_IDS,
  PIN_LEAGUE,
  PIN_PATHS,
  PIN_ITEM_PATHS,
  WHOLE_MARKET_PATHS,
} from './keep.ts'

type Json = Record<string, unknown>

const UNIQUE_LEADING_LINES = 3
const SCOUT_UNPATHED = 3
const SCOUT_UNIDENTIFIED = 2

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readJson(what: string, body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new Error(`${what}: the body is not valid JSON`)
  }
}

function readObject(what: string, body: Buffer): Json {
  const parsed = readJson(what, body)
  if (!isRecord(parsed)) throw new Error(`${what}: the body is not an object`)
  return parsed
}

function listOf(what: string, page: Json, key: string): unknown[] {
  const list = page[key]
  if (!Array.isArray(list)) throw new Error(`${what}: no ${key} array`)
  return list as unknown[]
}

const asJson = (value: unknown): Buffer => Buffer.from(JSON.stringify(value))

function idOf(entry: unknown): unknown {
  return isRecord(entry) ? entry.id : undefined
}

/** Keeps the overview lines whose id is in `ids`, and the `items` those lines name. */
function trimOverviewTo(ids: readonly string[]) {
  const wanted = new Set<unknown>(ids)
  return (body: Buffer): Buffer => {
    const page = readObject('not an exchange overview', body)
    const lines = listOf('not an exchange overview', page, 'lines').filter(
      line => wanted.has(idOf(line)),
    )
    const kept = new Set(lines.map(idOf))
    const items = listOf('not an exchange overview', page, 'items').filter(
      item => kept.has(idOf(item)),
    )
    return asJson({ ...page, lines, items })
  }
}

export const trimFragments = trimOverviewTo(PIN_FRAGMENT_IDS)

function listingCount(line: unknown): number {
  const count = isRecord(line) ? line.listingCount : undefined
  return typeof count === 'number' ? count : Number.POSITIVE_INFINITY
}

/** Keeps the first lines of a unique overview and the line with the fewest listings. */
export function trimUniques(body: Buffer): Buffer {
  const page = readObject('not a unique overview', body)
  const lines = listOf('not a unique overview', page, 'lines')
  const fewest = lines.reduce<number>(
    (best, line, at) =>
      listingCount(line) < listingCount(lines[best]) ? at : best,
    0,
  )
  return asJson({
    ...page,
    lines: lines.filter(
      (_line, at) => at < UNIQUE_LEADING_LINES || at === fewest,
    ),
  })
}

function scoutField(item: unknown, key: string): unknown {
  return isRecord(item) ? item[key] : undefined
}

/**
 * Keeps the poe2scout items whose `ApiId` is in `PIN_IDS` or whose
 * `BaseItemTypeId` is in `PIN_PATHS`, then the first few with an id and no
 * path and the first few with no id.
 */
export function trimScoutItems(body: Buffer): Buffer {
  const parsed = readJson('not a poe2scout item list', body)
  if (!Array.isArray(parsed)) {
    throw new Error('not a poe2scout item list: the body is not an array')
  }
  const items: unknown[] = parsed
  const ids = new Set<unknown>(PIN_IDS)
  const paths = new Set<unknown>(PIN_PATHS)
  const unpathed = items.filter(
    item =>
      typeof scoutField(item, 'ApiId') === 'string' &&
      scoutField(item, 'BaseItemTypeId') === null,
  )
  const unidentified = items.filter(item => scoutField(item, 'ApiId') === null)
  const extra = new Set<unknown>([
    ...unpathed.slice(0, SCOUT_UNPATHED),
    ...unidentified.slice(0, SCOUT_UNIDENTIFIED),
  ])
  return asJson(
    items.filter(
      item =>
        ids.has(scoutField(item, 'ApiId')) ||
        paths.has(scoutField(item, 'BaseItemTypeId')) ||
        extra.has(item),
    ),
  )
}

function marketPair(market: unknown): [string, string] | undefined {
  const pair = isRecord(market) ? market.market_pair : undefined
  return Array.isArray(pair) && pair.length === 2
    ? [String(pair[0]), String(pair[1])]
    : undefined
}

function keepsMarket([first, second]: [string, string]): boolean {
  const units = new Set([DIVINE_PATH, EXALTED_PATH])
  const listed = new Set<string>(PIN_ITEM_PATHS)
  const whole = new Set<string>(WHOLE_MARKET_PATHS)
  const divEx = units.has(first) && units.has(second)
  const againstUnit =
    (listed.has(first) && units.has(second)) ||
    (listed.has(second) && units.has(first))
  return divEx || againstUnit || whole.has(first) || whole.has(second)
}

/**
 * Keeps the pin league's div/ex market, every market between a listed path
 * and divine or exalted, and every market of `WHOLE_MARKET_PATHS`.
 */
export function trimHour(body: Buffer): Buffer {
  const hour = readObject('not an exchange hour', body)
  const markets = listOf('not an exchange hour', hour, 'markets').filter(
    market => {
      const pair = marketPair(market)
      return (
        isRecord(market) &&
        market.league === PIN_LEAGUE &&
        pair !== undefined &&
        keepsMarket(pair)
      )
    },
  )
  return asJson({ ...hour, markets })
}

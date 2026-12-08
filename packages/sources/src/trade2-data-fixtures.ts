import { recordEntry, type RecordEntry } from './fixtures.ts'
import {
  trade2Data,
  trade2DataDatasets,
  type Trade2DataDataset,
} from './trade2-data.ts'

const HEAD = 10
const STATIC_HEAD = 5
const REPEATED_IDS = 2
const UNIQUES = 2

type Group = { entries: unknown[] }
type Body<G extends Group> = { result: G[] }

/** Keeps the entries `keep` accepts; every group stays, even when it ends up empty. */
function filterEntries<G extends Group>(
  body: Body<G>,
  keep: (
    entry: G['entries'][number],
    at: number,
    siblings: G['entries'],
  ) => boolean,
): Body<G> {
  return {
    ...body,
    result: body.result.map(group => ({
      ...group,
      entries: group.entries.filter(keep),
    })),
  }
}

function trimmer<B>(
  parse: (json: unknown) => B,
  trim: (body: B) => B,
): (raw: Buffer) => Buffer {
  return raw =>
    Buffer.from(
      JSON.stringify(trim(parse(JSON.parse(raw.toString('utf8')) as unknown))),
    )
}

const { stats, items, static: staticData } = trade2Data.endpoints

function repeatedIds(ids: string[]): Set<string> {
  const counts = new Map<string, number>()
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1)
  return new Set(
    [...counts]
      .filter(([, count]) => count > 1)
      .slice(0, REPEATED_IDS)
      .map(([id]) => id),
  )
}

/**
 * The trims pick by rule, never by a hard-coded id, so a re-record on a new
 * game version cannot fail on an entry that no longer exists.
 */
export const trade2DataTrims = {
  stats: trimmer(
    json => stats.response.parse(json),
    body => {
      const repeated = repeatedIds(
        body.result.flatMap(group => group.entries.map(entry => entry.id)),
      )
      return filterEntries(
        body,
        (entry, at) => at < HEAD || repeated.has(entry.id),
      )
    },
  ),

  items: trimmer(
    json => items.response.parse(json),
    body => {
      const all = body.result.flatMap(group => group.entries)
      const extras = new Set([
        ...all.filter(entry => entry.flags?.unique === true).slice(0, UNIQUES),
        ...all.filter(entry => (entry.disc ?? '') !== '').slice(0, 1),
      ])
      return filterEntries(body, (entry, at) => at < HEAD || extras.has(entry))
    },
  ),

  static: trimmer(
    json => staticData.response.parse(json),
    body =>
      filterEntries(body, (entry, at, siblings) => {
        const separator = siblings.find(sibling => sibling.id === 'sep')
        return at < STATIC_HEAD || entry === separator
      }),
  ),
}

/** The trade2-data record list: every dataset, trimmed except the small filters. */
export function trade2DataRecordEntries(): RecordEntry[] {
  return trade2DataDatasets.map((dataset: Trade2DataDataset) => {
    const entry = recordEntry(
      trade2Data,
      dataset,
      {},
      `trade2-data/${dataset}.json`,
    )
    return dataset === 'filters'
      ? entry
      : { ...entry, trim: trade2DataTrims[dataset] }
  })
}

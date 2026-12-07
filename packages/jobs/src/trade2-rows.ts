import {
  refTradeFilters,
  refTradeItems,
  refTradeStatic,
  refTradeStats,
  type ImportRow,
  type RefTable,
  type TradeFilterEntry,
  type TradeFilterGroup,
  type TradeGroup,
  type TradeItemEntry,
  type TradeRowData,
  type TradeStaticEntry,
  type TradeStatEntry,
} from '@poe2/db'
import type { Trade2DataDataset, trade2Data } from '@poe2/sources'
import type { z } from 'zod'

export type Trade2Data<D extends Trade2DataDataset> = z.output<
  (typeof trade2Data.endpoints)[D]['response']
>

export type Trade2Rows<R> = {
  rows: R[]
  /** Entries the import leaves out on purpose. */
  skipped: number
  warnings: string[]
}

type StatRow = ImportRow<typeof refTradeStats> & {
  data: TradeRowData<TradeStatEntry>
}

type ItemRow = ImportRow<typeof refTradeItems> & {
  data: TradeRowData<TradeItemEntry>
}

type StaticRow = ImportRow<typeof refTradeStatic> & {
  data: TradeRowData<TradeStaticEntry>
}

type FilterRow = ImportRow<typeof refTradeFilters> & {
  data: TradeRowData<TradeFilterEntry, TradeFilterGroup>
}

export const trade2Tables = {
  stats: refTradeStats,
  items: refTradeItems,
  static: refTradeStatic,
  filters: refTradeFilters,
} satisfies Record<Trade2DataDataset, RefTable>

const SEPARATOR = 'sep'

function build<G, E, R>(
  groups: readonly G[],
  entriesOf: (group: G) => readonly E[],
  toRow: (group: G, entry: E) => R | undefined,
): { rows: R[]; skipped: number; warnings: string[] } {
  const rows: R[] = []
  let skipped = 0
  for (const group of groups) {
    for (const entry of entriesOf(group)) {
      const row = toRow(group, entry)
      if (row === undefined) skipped++
      else rows.push(row)
    }
  }
  return { rows, skipped, warnings: [] }
}

function groupOf(group: {
  id: string
  label?: string | null | undefined
}): TradeGroup {
  return {
    id: group.id,
    ...(group.label == null ? {} : { label: group.label }),
  }
}

function filterGroupOf(group: {
  id: string
  title?: string | undefined
  hidden?: boolean | undefined
}): TradeFilterGroup {
  return {
    id: group.id,
    ...(group.title === undefined ? {} : { title: group.title }),
    hidden: group.hidden ?? false,
  }
}

/** One row per dataset entry, the whole entry kept under its group. Repeated keys are not merged: the import refuses them. */
export const trade2Rows = {
  stats: (body): Trade2Rows<StatRow> =>
    build(
      body.result,
      group => group.entries,
      (group, entry) => ({
        statId: entry.id,
        text: entry.text,
        data: { group: groupOf(group), entry },
      }),
    ),

  items: (body): Trade2Rows<ItemRow> =>
    build(
      body.result,
      group => group.entries,
      (group, entry) => ({
        type: entry.type,
        name: entry.name ?? '',
        disc: entry.disc ?? '',
        data: { group: groupOf(group), entry },
      }),
    ),

  static: (body): Trade2Rows<StaticRow> =>
    build(
      body.result,
      group => group.entries,
      (group, entry) =>
        entry.id === SEPARATOR
          ? undefined
          : {
              staticId: entry.id,
              data: { group: groupOf(group), entry },
            },
    ),

  filters: (body): Trade2Rows<FilterRow> =>
    build(
      body.result,
      group => group.filters,
      (group, entry) => ({
        filterId: entry.id,
        data: {
          group: filterGroupOf(group),
          entry,
        },
      }),
    ),
} satisfies {
  [D in Trade2DataDataset]: (body: Trade2Data<D>) => Trade2Rows<unknown>
}

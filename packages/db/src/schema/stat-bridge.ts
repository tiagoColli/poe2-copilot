import type { BridgeMethod, UnmatchedReason } from '@poe2/core'
import { sql } from 'drizzle-orm'
import { check, index, pgTable, text, unique } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const statBridge = pgTable(
  'stat_bridge',
  {
    id: id(),
    tradeStatId: text(),
    tradeGroup: text(),
    repoeStatIds: text(),
    method: text().$type<BridgeMethod>(),
    reason: text().$type<UnmatchedReason>(),
    tradeTexts: text().array(),
    repoeText: text(),
    ...timestamps,
  },
  t => [
    unique('stat_bridge_sides_unique')
      .on(t.tradeStatId, t.repoeStatIds)
      .nullsNotDistinct(),
    index().on(t.repoeStatIds),
    check(
      'stat_bridge_side_check',
      sql`${t.tradeStatId} is not null or ${t.repoeStatIds} is not null`,
    ),
    check(
      'stat_bridge_group_check',
      sql`(${t.tradeStatId} is null) = (${t.tradeGroup} is null)`,
    ),
    check(
      'stat_bridge_method_check',
      sql`(${t.method} is null) = (${t.tradeStatId} is null or ${t.repoeStatIds} is null)`,
    ),
    check(
      'stat_bridge_reason_check',
      sql`(${t.reason} is null) = (${t.method} is not null)`,
    ),
    check(
      'stat_bridge_method_value_check',
      sql`${t.method} in ('listed', 'hash', 'text')`,
    ),
    check(
      'stat_bridge_reason_value_check',
      sql`${t.reason} in ('no-match', 'ambiguous-text')`,
    ),
  ],
)

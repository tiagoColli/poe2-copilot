import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const gameVersions = pgTable('game_versions', {
  id: id(),
  version: text().notNull().unique(),
  releasedAt: timestamp({ withTimezone: true }).notNull().unique(),
  releasedAtEstimated: boolean().notNull().default(true),
  ...timestamps,
})

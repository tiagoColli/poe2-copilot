import {
  boolean,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'
import { gameVersions } from './game-versions.ts'

export const leagues = pgTable(
  'leagues',
  {
    id: id(),
    name: text().notNull(),
    realm: text().notNull(),
    startsAt: timestamp({ withTimezone: true }),
    endsAt: timestamp({ withTimezone: true }),
    active: boolean().notNull(),
    gameVersionId: uuid().references(() => gameVersions.id),
    ...timestamps,
  },
  t => [unique().on(t.name, t.realm)],
)

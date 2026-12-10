import { sql } from 'drizzle-orm'
import { boolean, check, pgTable, text } from 'drizzle-orm/pg-core'
import { id, timestamps } from '../columns.ts'

export const USER_ROLES = ['admin', 'member'] as const
export type UserRole = (typeof USER_ROLES)[number]

export const users = pgTable(
  'users',
  {
    id: id(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    role: text().notNull().default('member'),
    ...timestamps,
  },
  t => [
    check(
      'users_role_check',
      sql`${t.role} in (${sql.raw(USER_ROLES.map(role => `'${role}'`).join(', '))})`,
    ),
  ],
)

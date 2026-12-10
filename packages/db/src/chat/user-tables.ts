import { sql } from 'drizzle-orm'
import type { Db } from '../client.ts'

export type UserOwnedTable = {
  table: string
  column: string
  /** What the database does to the row when the user goes. */
  onDelete:
    'cascade' | 'set null' | 'restrict' | 'no action' | 'set default' | 'none'
}

const ACTIONS = {
  a: 'no action',
  r: 'restrict',
  c: 'cascade',
  n: 'set null',
  d: 'set default',
} as const

/**
 * Every column that points at a user: foreign keys to `users` from the
 * catalog, plus any `user_id` or `*_user_id` column without one (`none`).
 * A new table with a user column shows up here without anyone listing it.
 */
export async function userOwnedTables(db: Db): Promise<UserOwnedTable[]> {
  const result = await db.execute<{
    table_name: string
    column_name: string
    action: string | null
  }>(sql`
    select table_name, column_name, max(action) as action from (
      select cl.relname as table_name, att.attname as column_name,
             con.confdeltype::text as action
      from pg_constraint con
      join pg_class cl on cl.oid = con.conrelid
      join pg_namespace ns on ns.oid = cl.relnamespace
      join pg_attribute att on att.attrelid = con.conrelid
        and att.attnum = any (con.conkey)
      where con.contype = 'f'
        and ns.nspname = 'public'
        and con.confrelid = 'public.users'::regclass
      union all
      select cols.table_name, cols.column_name, null
      from information_schema.columns cols
      where cols.table_schema = 'public'
        and (cols.column_name = 'user_id' or cols.column_name like '%\_user\_id')
    ) found
    where table_name <> 'users'
    group by table_name, column_name
    order by table_name, column_name
  `)
  return result.rows.map(row => ({
    table: row.table_name,
    column: row.column_name,
    onDelete:
      row.action === null
        ? 'none'
        : ACTIONS[row.action as keyof typeof ACTIONS],
  }))
}

import { describe, expect, test } from 'vitest'
import { createTableSql } from '../test-fixture.ts'
import {
  accounts,
  invites,
  sessions,
  USER_ROLES,
  users,
  verifications,
} from './index.ts'

async function ddl(table: Parameters<typeof createTableSql>[0]) {
  return (await createTableSql(table)).join('\n')
}

const tables = [
  ['users', users],
  ['sessions', sessions],
  ['accounts', accounts],
  ['verifications', verifications],
  ['invites', invites],
] as const

describe('login tables follow the naming rules', () => {
  test.each(tables)(
    '%s has a database-made uuid v7 key',
    async (name, table) => {
      const sql = await ddl(table)
      expect(sql.startsWith(`CREATE TABLE "${name}" (`)).toBe(true)
      expect(sql).toContain('"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL')
    },
  )

  test.each(tables)(
    '%s keeps every timestamp as timestamptz',
    async (_name, table) => {
      const sql = await ddl(table)
      expect(sql).not.toMatch(/timestamp(?! with time zone)/)
      expect(sql).toContain('"created_at" timestamp with time zone')
    },
  )
})

describe('users', () => {
  test('has a unique email and a role that defaults to member', async () => {
    const sql = await ddl(users)
    expect(sql).toMatch(/UNIQUE\("email"\)/)
    expect(sql).toContain('"role" text DEFAULT \'member\' NOT NULL')
    expect(sql).toContain('"email_verified" boolean DEFAULT false NOT NULL')
  })

  test('limits the role to the known roles', async () => {
    const sql = await ddl(users)
    const list = USER_ROLES.map(role => `'${role}'`).join(', ')
    expect(sql).toContain(`CHECK ("users"."role" in (${list}))`)
    expect([...USER_ROLES]).toEqual(['admin', 'member'])
  })
})

describe('sessions and accounts', () => {
  test.each([
    ['sessions', sessions],
    ['accounts', accounts],
  ] as const)('%s are deleted with their user', async (_name, table) => {
    const sql = await ddl(table)
    expect(sql).toMatch(
      /FOREIGN KEY \("user_id"\) REFERENCES "public"\."users"\("id"\) ON DELETE cascade/,
    )
  })

  test('sessions have a unique token', async () => {
    expect(await ddl(sessions)).toMatch(/UNIQUE\("token"\)/)
  })
})

describe('invites', () => {
  test('has a unique lowercase email and keeps the invite when the inviter goes', async () => {
    const sql = await ddl(invites)
    expect(sql).toMatch(/UNIQUE\("email"\)/)
    expect(sql).toContain('"invites"."email" = lower("invites"."email")')
    expect(sql).toMatch(
      /FOREIGN KEY \("invited_by_user_id"\) REFERENCES "public"\."users"\("id"\) ON DELETE set null/,
    )
  })
})

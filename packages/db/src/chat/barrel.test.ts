import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { is } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import * as barrel from '../index.ts'

/** Better Auth owns these tables (and the invite list); not user data under the data layer. */
const ALLOWED = new Set(['sessions', 'accounts', 'invites'])

describe('the @poe2/db barrel', () => {
  test('exports no table that has a user column except the auth tables', () => {
    const offenders: string[] = []
    for (const value of Object.values(barrel)) {
      if (!is(value, PgTable)) continue
      const config = getTableConfig(value)
      const hasUserColumn = config.columns.some(column =>
        /user_?id$/i.test(column.name),
      )
      if (hasUserColumn && !ALLOWED.has(config.name))
        offenders.push(config.name)
    }
    expect(offenders).toEqual([])
  })

  test('does not export the pasted items table', () => {
    const names = Object.values(barrel)
      .filter(value => is(value, PgTable))
      .map(value => getTableConfig(value as PgTable).name)
    expect(names).not.toContain('pasted_items')
    expect(names).not.toContain('conversation_summaries')
  })
})

describe('the ai package', () => {
  test('is imported statically nowhere in chat/ (type imports aside); only parts.ts loads it', () => {
    const dir = import.meta.dirname
    const files = readdirSync(dir).filter(
      name => name.endsWith('.ts') && !name.includes('.test.'),
    )
    const staticImport = /^import\s+(?!type\b)[^'"]*from\s+['"]ai['"]/m
    const offenders = files.filter(name =>
      staticImport.test(readFileSync(join(dir, name), 'utf8')),
    )
    expect(offenders).toEqual([])
    expect(files).toContain('parts.ts')
  })
})

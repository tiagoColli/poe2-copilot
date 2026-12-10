import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { originSchema, originsSchema, withOrigins } from './origin.ts'

const AT = '2026-12-01T10:00:00.000Z'

describe('originSchema', () => {
  test('accepts a fetched and an imported origin and rejects both or neither', () => {
    expect(
      originSchema.safeParse({ source: 'poe-ninja', fetchedAt: AT }).success,
    ).toBe(true)
    expect(
      originSchema.safeParse({ source: 'notes', importedAt: AT }).success,
    ).toBe(true)
    expect(
      originSchema.safeParse({
        source: 'x',
        fetchedAt: AT,
        importedAt: AT,
      }).success,
    ).toBe(false)
    expect(originSchema.safeParse({ source: 'x' }).success).toBe(false)
  })

  test('accepts a game version, a league, a status and an https url', () => {
    expect(
      originSchema.parse({
        source: 'guide',
        importedAt: AT,
        gameVersion: '0.5.5',
        league: 'Rise of the Abyssal',
        status: 'unreviewed',
        url: 'https://example.com/guide',
      }),
    ).toMatchObject({ status: 'unreviewed', gameVersion: '0.5.5' })
  })

  test.each([
    ['a bad time', { source: 'x', fetchedAt: 'yesterday' }],
    ['an empty source', { source: '', fetchedAt: AT }],
    ['a status outside the list', { source: 'x', fetchedAt: AT, status: 'ok' }],
    [
      'a javascript url',
      { source: 'x', importedAt: AT, url: 'javascript:alert(1)' },
    ],
    ['a source over the cap', { source: 'a'.repeat(201), fetchedAt: AT }],
  ])('rejects %s', (_name, value) => {
    expect(originSchema.safeParse(value).success).toBe(false)
  })
})

describe('withOrigins', () => {
  test('adds an origins list to a result shape', () => {
    const schema = z.object(withOrigins({ n: z.number() }))
    expect(
      schema.parse({ n: 1, origins: [{ source: 'x', fetchedAt: AT }] }),
    ).toEqual({ n: 1, origins: [{ source: 'x', fetchedAt: AT }] })
    expect(schema.shape.origins).toBe(originsSchema)
  })
})

describe('the package', () => {
  test('every file imports only zod', () => {
    const dir = import.meta.dirname
    const files = readdirSync(dir).filter(
      f => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    )
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8')
      const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map(
        m => m[1],
      )
      for (const s of specifiers) {
        expect(s === 'zod' || s?.startsWith('./')).toBe(true)
      }
    }
  })
})

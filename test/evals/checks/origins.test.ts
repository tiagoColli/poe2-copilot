import { createRegistry, defineTool, withOrigins, registry } from '@poe2/tools'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { ToolCallRecord } from '../transcript.ts'
import { originsPresent } from './origins.ts'

const ok = (
  name: string,
  result: unknown,
  extra: Partial<ToolCallRecord> = {},
): ToolCallRecord => ({
  name,
  input: {},
  result,
  ok: true,
  ...extra,
})
const origin = { source: 'poe-ninja', fetchedAt: '2026-12-09T10:00:00.000Z' }

const unionTool = defineTool({
  name: 'union_tool',
  description: 'x',
  input: z.object({}),
  output: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
  handler: () => ({ a: 'x' }),
})
const stub = createRegistry([
  defineTool({
    name: 'sourced',
    description: 'x',
    input: z.object({}),
    output: z.object(withOrigins({ results: z.array(z.string()) })),
    handler: () => ({ results: [], origins: [] }),
  }),
  unionTool,
  ...['ping', 'load_skill', 'memory_save'].flatMap(name => {
    const tool = registry.get(name)
    return tool === undefined ? [] : [tool]
  }),
])

describe('originsPresent', () => {
  test('O1 valid origins pass', () => {
    expect(
      originsPresent(
        [ok('sourced', { results: ['a'], origins: [origin] })],
        stub,
      ).ok,
    ).toBe(true)
  })
  test('O2 fails a result without origins, naming the tool', () => {
    const result = originsPresent([ok('sourced', { results: ['a'] })], stub)
    expect(result.failures[0]?.tool).toBe('sourced')
  })
  test('O3 an origin with both fetchedAt and importedAt fails', () => {
    const bad = { ...origin, importedAt: '2026-12-09T10:00:00.000Z' }
    expect(
      originsPresent([ok('sourced', { results: ['a'], origins: [bad] })], stub)
        .ok,
    ).toBe(false)
  })
  test('O4 no hits with an empty origins list passes', () => {
    expect(
      originsPresent([ok('sourced', { results: [], origins: [] })], stub).ok,
    ).toBe(true)
  })
  test('O5 an empty origins list on a result with hits fails', () => {
    expect(
      originsPresent([ok('sourced', { results: ['a'], origins: [] })], stub).ok,
    ).toBe(false)
  })
  test('O9 two results, only the bad one fails', () => {
    const result = originsPresent(
      [
        ok('sourced', { results: ['7'], origins: [origin] }),
        ok('sourced', { results: ['7'], origins: [] }),
      ],
      stub,
    )
    expect(result.failures).toHaveLength(1)
  })
  test('O6 a tool with no origins in its schema is skipped', () => {
    expect(originsPresent([ok('ping', { ok: true })], stub).ok).toBe(true)
  })
  test('O7 a failed result is skipped', () => {
    expect(
      originsPresent([ok('sourced', 'boom', { ok: false })], stub).ok,
    ).toBe(true)
  })
  test('O8 load_skill is skipped', () => {
    expect(originsPresent([ok('load_skill', { found: true })], stub).ok).toBe(
      true,
    )
  })
  test('O10 a tool whose output is not an object schema is skipped', () => {
    expect(originsPresent([ok('union_tool', { a: 'x' })], stub).ok).toBe(true)
  })
  test('O11 memory_save is exempt', () => {
    expect(originsPresent([ok('memory_save', { id: '1' })], stub).ok).toBe(true)
  })
})

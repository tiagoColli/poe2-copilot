import { describe, expect, test } from 'vitest'
import { normalizeLines } from './normalize.ts'
import { parseItemTextTraced } from './parse.ts'
import { listFixtures, readExpected } from './test-fixtures.ts'
import type { TraceEntry } from './trace.ts'

const fixtures = listFixtures()
const BOOLEAN_OWNERS = new Set(['flag', 'cannotUse'])
const NO_PATH_OWNERS = new Set(['separator', 'blank'])

function resolve(root: unknown, path: string): unknown {
  let value = root
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
  }
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('text' in record) return textOf(record.text)
    if ('name' in record) return textOf(record.name)
    return Object.values(record).map(textOf).join('')
  }
  return ''
}

function letters(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, '')
}

function problem(item: unknown, entry: TraceEntry): string | undefined {
  if (NO_PATH_OWNERS.has(entry.owner)) return undefined
  if (entry.path === undefined) return `line ${String(entry.line)} has no path`
  const value = resolve(item, entry.path)
  if (BOOLEAN_OWNERS.has(entry.owner)) {
    return value === true ? undefined : `${entry.path} is not true`
  }
  const found = letters(textOf(value))
  const line = letters(entry.text)
  if (found === '' || !(line.includes(found) || found.includes(line))) {
    return `line ${String(entry.line)} "${entry.text}" → ${entry.path} = ${JSON.stringify(value)}`
  }
  return undefined
}

describe('line accounting', () => {
  test.each(fixtures.map(fixture => [fixture.name, fixture] as const))(
    'every input line of %s has exactly one owner',
    (_name, fixture) => {
      const options = readExpected(fixture)?.options ?? {}
      const { result, trace } = parseItemTextTraced(fixture.text, options)
      expect(result.ok).toBe(true)
      const lineCount = normalizeLines(fixture.text).length
      expect(trace.map(entry => entry.line)).toEqual(
        Array.from({ length: lineCount }, (_, i) => i),
      )
      const item = result.ok ? result.item : undefined
      expect(trace.flatMap(entry => problem(item, entry) ?? [])).toEqual([])
    },
  )
})

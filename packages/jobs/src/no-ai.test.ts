import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return name.endsWith('.ts') && !name.includes('.test.') ? [path] : []
  })
}

/** A value import (not `import type`) of these reaches the SDK or Better Auth at load. */
const FORBIDDEN = /^import\s+(?!type\b)[^'"]*from\s+['"](ai|@poe2\/model)['"]/m

describe('the jobs package does not load the SDK', () => {
  test('no static value import of ai or the model package index (the keyless worker and the 256 MB tools server load it)', () => {
    const offenders = sourceFiles(import.meta.dirname).filter(file =>
      FORBIDDEN.test(readFileSync(file, 'utf8')),
    )
    expect(offenders).toEqual([])
  })

  test('the memory step imports only the pure subpath of the model package', () => {
    const text = readFileSync(
      join(import.meta.dirname, 'memory', 'review-memories.ts'),
      'utf8',
    )
    expect(text).toContain("from '@poe2/model/memory'")
  })
})

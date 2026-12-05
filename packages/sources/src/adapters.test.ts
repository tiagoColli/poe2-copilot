import { describe, expect, test } from 'vitest'
import { adapters } from './adapters.ts'
import { sourceSettings, type SourceAdapter } from './define.ts'
import { recordList } from './fixtures.ts'

describe('the adapter list', () => {
  test('the adapter list has unique names and valid settings', () => {
    const settings = sourceSettings(adapters)
    expect(Object.keys(settings)).toHaveLength(adapters.length)
    expect(settings).toHaveProperty('poe-ninja')
  })

  test('the record list has entries to check', () => {
    expect(recordList.length).toBeGreaterThan(0)
  })

  test.each(recordList.map(entry => [entry.file, entry.adapter] as const))(
    'the adapter recorded in %s is in the adapter list',
    (_file, adapter) => {
      const listed: readonly SourceAdapter[] = adapters
      expect(listed).toContain(adapter)
    },
  )
})

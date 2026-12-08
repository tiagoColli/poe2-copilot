import { describe, expect, test } from 'vitest'
import { adapters } from './adapters.ts'
import { defineSource, sourceSettings, type SourceAdapter } from './define.ts'
import { recordList } from './fixtures.ts'

describe('the adapter list', () => {
  test('the adapter list has unique names and valid settings', () => {
    const settings = sourceSettings(adapters)
    expect(Object.keys(settings)).toHaveLength(adapters.length)
    expect(settings).toHaveProperty('poe-ninja')
  })

  const second = defineSource({
    ...adapters[0],
    name: 'second',
    origin: 'https://second.test',
  })

  test.each(
    [...adapters, second].map(adapter => [adapter.name, adapter] as const),
  )('%s has an origin, and the client settings carry it', (name, adapter) => {
    expect(URL.parse(adapter.origin)?.origin).toBe(adapter.origin)
    const settings: Record<string, { origin?: string }> = sourceSettings([
      ...adapters,
      second,
    ])
    expect(settings[name]?.origin).toBe(adapter.origin)
  })

  function deniedAdapter(origin: string) {
    return defineSource({ ...adapters[0], name: 'guides', origin })
  }

  test('A1 sourceSettings refuses an adapter whose origin is a denied host', () => {
    expect(() => sourceSettings([deniedAdapter('https://maxroll.gg')])).toThrow(
      'guides: origin https://maxroll.gg is a links-only site',
    )
  })

  test('A2 a denied origin with a subdomain is refused', () => {
    expect(() =>
      sourceSettings([deniedAdapter('https://www.mobalytics.gg')]),
    ).toThrow('guides: origin https://www.mobalytics.gg is a links-only site')
  })

  test('A5 the adapter list check fails when a denied adapter is added', () => {
    expect(() =>
      sourceSettings([...adapters, deniedAdapter('https://maxroll.gg')]),
    ).toThrow('links-only site')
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

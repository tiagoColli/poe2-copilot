import {
  createRawRegistry,
  RawDatasetRefusedError,
  type RawDatasetEntry,
} from '@poe2/core'
import { z } from 'zod'
import { describe, expect, test } from 'vitest'
import { adapters } from './adapters.ts'
import { defineEndpoint, defineSource } from './define.ts'
import { adapterDatasets, rawRegistry } from './raw-datasets.ts'

const FORBIDDEN_SOURCES = new Set([
  'vendor',
  'youtube',
  'maxroll',
  'mobalytics',
])
const FORBIDDEN_KIND =
  /transcript|caption|subtitle|guide|forum|thread|comment|paste/i

function forbidden({ source, kind }: RawDatasetEntry): boolean {
  return (
    FORBIDDEN_SOURCES.has(source.toLowerCase()) || FORBIDDEN_KIND.test(kind)
  )
}

function refusal(source: string, dataset: string): unknown {
  try {
    rawRegistry.check(source, dataset)
  } catch (error) {
    return error
  }
  return undefined
}

describe('rawRegistry', () => {
  test('accepts the manual patch-note dataset', () => {
    expect(() => {
      rawRegistry.check('manual', 'patch-note')
    }).not.toThrow()
  })

  test('accepts the poe.ninja leagues endpoint', () => {
    expect(() => {
      rawRegistry.check('poe-ninja', 'leagues')
    }).not.toThrow()
  })

  test.each(
    adapters.flatMap(adapter =>
      Object.keys(adapter.endpoints).map(endpoint => [
        `${adapter.name}/${endpoint}`,
        adapter.name,
        endpoint,
      ]),
    ),
  )(
    'every adapter endpoint is a registered raw dataset: %s',
    (_name, source, endpoint) => {
      expect(() => {
        rawRegistry.check(source, endpoint)
      }).not.toThrow()
    },
  )

  test.each([
    ['poe-ninja', 'leagues'],
    ['poe-ninja', 'exchange-overview:Runes of Aldur:Currency'],
    ['poe-ninja', 'exchange-details:Runes of Aldur:Currency:divine-orb'],
    ['poe-ninja', 'unique-overview:Runes of Aldur:UniqueWeapons'],
    ['poe-ninja', 'unique-history:Runes of Aldur:UniqueWeapons:753'],
    ['poe2scout', 'leagues'],
    ['poe2scout', 'items:Runes of Aldur'],
    ['poe2scout', 'daily-history:Runes of Aldur:currency:291'],
  ])('accepts the backfill pair %s/%s', (source, dataset) => {
    expect(refusal(source, dataset)).toBeUndefined()
  })

  test.each([
    ['poe2scout', 'History:Runes of Aldur'],
    ['poe-ninja', 'search:x'],
    ['poe2scout', 'exchange-details:x'],
  ])('refuses the unregistered pair %s/%s', (source, dataset) => {
    expect(refusal(source, dataset)).toBeInstanceOf(RawDatasetRefusedError)
  })

  test('registers the poe-ninja leagues pair once', () => {
    expect(
      rawRegistry.entries.filter(
        entry => entry.source === 'poe-ninja' && entry.kind === 'leagues',
      ),
    ).toHaveLength(1)
  })

  test('refuses a video transcript', () => {
    expect(refusal('vendor', 'transcript:yt-abc')).toBeInstanceOf(
      RawDatasetRefusedError,
    )
  })

  test('refuses guide-site text', () => {
    expect(refusal('maxroll', 'guide:build')).toBeInstanceOf(
      RawDatasetRefusedError,
    )
  })

  test('refuses a GGG forum page', () => {
    expect(refusal('ggg', 'forum-thread:3456')).toBeInstanceOf(
      RawDatasetRefusedError,
    )
  })

  test('registers at least one pair', () => {
    expect(rawRegistry.entries.length).toBeGreaterThan(0)
  })

  test.each(
    rawRegistry.entries.map(entry => [`${entry.source}/${entry.kind}`, entry]),
  )('no registered pair is a forbidden source or kind: %s', (_name, entry) => {
    expect(forbidden(entry)).toBe(false)
  })

  test('the forbidden-pair check catches a forum page added to a registry', () => {
    const probe = createRawRegistry([
      ...rawRegistry.entries,
      { source: 'ggg', kind: 'forum-thread' },
    ])
    expect(probe.entries.filter(forbidden)).toEqual([
      { source: 'ggg', kind: 'forum-thread' },
    ])
  })

  test.each([
    { source: 'ggg', kind: 'Forum' },
    { source: 'youtube-x', kind: 'captions' },
    { source: 'ggg', kind: 'threads' },
    { source: 'YouTube', kind: 'video' },
    { source: 'reddit', kind: 'comments' },
    { source: 'vendor', kind: 'subtitles' },
  ])('the forbidden-pair check catches $source/$kind', entry => {
    expect(forbidden(entry)).toBe(true)
  })
})

describe('adapterDatasets', () => {
  test('gives one pair per adapter endpoint', () => {
    const endpoint = defineEndpoint({
      params: z.object({}),
      url: () => 'https://h.test/',
      response: z.unknown(),
    })
    const adapter = defineSource({
      name: 'two-endpoints',
      origin: 'https://h.test',
      rateLimit: { rules: [{ hits: 1, periodS: 1, restrictS: 0 }] },
      cacheTtlMs: 0,
      endpoints: { first: endpoint, second: endpoint },
    })
    expect(adapterDatasets([adapter])).toEqual([
      { source: 'two-endpoints', kind: 'first' },
      { source: 'two-endpoints', kind: 'second' },
    ])
  })
})

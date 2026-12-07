import { describe, expect, test } from 'vitest'
import { RawDatasetRefusedError } from './errors.ts'
import { createRawRegistry, datasetKind } from './registry.ts'

const registry = createRawRegistry([
  { source: 'poe-ninja', kind: 'leagues' },
  { source: 'poe-ninja', kind: 'exchange-details' },
  { source: 'ggg', kind: 'exchange-file' },
])

function refusal(source: string, dataset: string): unknown {
  try {
    registry.check(source, dataset)
  } catch (error) {
    return error
  }
  return undefined
}

describe('datasetKind', () => {
  test('is the text before the first colon', () => {
    expect(datasetKind('exchange-details:Dawn:currency:divine')).toBe(
      'exchange-details',
    )
  })

  test('is the whole dataset without a colon', () => {
    expect(datasetKind('leagues')).toBe('leagues')
  })
})

describe('createRawRegistry().check', () => {
  test('a registered pair passes', () => {
    expect(() => {
      registry.check('poe-ninja', 'leagues')
    }).not.toThrow()
  })

  test('a dataset with parameters passes on its kind', () => {
    expect(() => {
      registry.check('poe-ninja', 'exchange-details:Dawn:currency:divine')
    }).not.toThrow()
  })

  test('a trailing colon still names the kind', () => {
    expect(() => {
      registry.check('poe-ninja', 'leagues:')
    }).not.toThrow()
  })

  test('a video transcript is refused', () => {
    expect(refusal('vendor', 'transcript:abc')).toMatchObject({
      constructor: RawDatasetRefusedError,
      source: 'vendor',
      kind: 'transcript',
    })
  })

  test('guide-site text is refused', () => {
    expect(refusal('maxroll', 'guide:monk-build')).toBeInstanceOf(
      RawDatasetRefusedError,
    )
  })

  test.each([
    ['ggg', 'leagues'],
    ['poe-ninja', 'exchange-file'],
  ])(
    'a source and a kind registered only in other pairs are refused: %s / %s',
    (source, dataset) => {
      expect(refusal(source, dataset)).toBeInstanceOf(RawDatasetRefusedError)
    },
  )

  test('a pair does not match another split of the same characters', () => {
    const joined = createRawRegistry([{ source: 'ab', kind: 'c' }])
    expect(() => {
      joined.check('a', 'bc')
    }).toThrow(RawDatasetRefusedError)
  })

  test('a registered source with an unregistered kind is refused', () => {
    expect(refusal('ggg', 'forum-thread:3456')).toMatchObject({
      constructor: RawDatasetRefusedError,
      source: 'ggg',
      kind: 'forum-thread',
    })
  })

  test('source names match exactly', () => {
    expect(refusal('POE-NINJA', 'leagues')).toBeInstanceOf(
      RawDatasetRefusedError,
    )
  })

  test.each([
    ['__proto__', 'leagues'],
    ['toString', 'toString'],
    ['constructor', 'constructor'],
  ])('object property names are unknown names: %s / %s', (source, dataset) => {
    expect(refusal(source, dataset)).toBeInstanceOf(RawDatasetRefusedError)
  })

  test.each([
    ['an empty dataset', '', 'dataset is empty'],
    ['an empty kind', ':Dawn', 'empty kind'],
    ['a control character', 'leagues\n', 'control character'],
    ['513 characters', `leagues:${'x'.repeat(505)}`, 'longer than 512'],
  ])('%s is a caller mistake, not a refusal', (_name, dataset, message) => {
    const error = refusal('poe-ninja', dataset)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(RawDatasetRefusedError)
    expect((error as Error).message).toContain(message)
  })

  test('512 characters are allowed', () => {
    expect(() => {
      registry.check('poe-ninja', `leagues:${'x'.repeat(504)}`)
    }).not.toThrow()
  })

  test('duplicate entries are merged', () => {
    const merged = createRawRegistry([
      { source: 'poe-ninja', kind: 'leagues' },
      { source: 'poe-ninja', kind: 'leagues' },
      { source: 'ggg', kind: 'leagues' },
    ])
    expect(merged.entries).toEqual([
      { source: 'poe-ninja', kind: 'leagues' },
      { source: 'ggg', kind: 'leagues' },
    ])
  })

  test('the refusal names source and kind, not the full dataset', () => {
    const error = refusal('vendor', 'transcript:secret-video-id') as Error
    expect(error.message).toContain('vendor')
    expect(error.message).toContain('transcript')
    expect(error.message).not.toContain('secret-video-id')
  })
})

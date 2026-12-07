import { describe, expect, test } from 'vitest'
import { sourceSettings } from './define.ts'
import { SourceSchemaError } from './errors.ts'
import { parseSourceBody, type SourceRaw } from './fetch.ts'
import { rawRegistry } from './raw-datasets.ts'
import { repoe, repoeDatasets, type RepoeDataset } from './repoe.ts'

const SITE = 'https://repoe-fork.github.io/poe2/'

function raw(body: unknown): SourceRaw {
  return {
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    fetchedAt: new Date(0),
    cache: 'bypass',
    url: SITE,
  }
}

function drift(dataset: RepoeDataset, body: unknown): SourceSchemaError {
  try {
    parseSourceBody(repoe, dataset, raw(body))
  } catch (error) {
    if (error instanceof SourceSchemaError) return error
    throw error
  }
  throw new Error(`expected ${dataset} to fail its schema`)
}

const lifeMod = {
  domain: 'item',
  generation_type: 'prefix',
  type: 'IncreasedLife',
  required_level: 80,
  stats: [{ id: 'base_maximum_life', max: 214, min: 200 }],
  text: '+(200-214) to maximum Life',
}

describe('the repoe adapter', () => {
  test('repoe has one endpoint per dataset with its min.json URL, plus the index page', () => {
    const urls = Object.fromEntries(
      Object.entries(repoe.endpoints).map(([name, endpoint]) => [
        name,
        endpoint.url({}),
      ]),
    )
    expect(urls).toEqual({
      index: SITE,
      item_classes: `${SITE}item_classes.min.json`,
      base_items: `${SITE}base_items.min.json`,
      mods: `${SITE}mods.min.json`,
      mods_by_base: `${SITE}mods_by_base.min.json`,
      stat_value_handlers: `${SITE}stat_value_handlers.min.json`,
      stat_translations: `${SITE}stat_translations/stat_descriptions.min.json`,
      stats_by_file: `${SITE}stats_by_file.min.json`,
      uniques: `${SITE}uniques.min.json`,
      flavour: `${SITE}flavour.min.json`,
      skill_gems: `${SITE}skill_gems.min.json`,
      ascendancies: `${SITE}ascendancies.min.json`,
      augments: `${SITE}augments.min.json`,
      keywords: `${SITE}keywords.min.json`,
      tag_details: `${SITE}tag_details.min.json`,
    })
  })

  test('the dataset list is every endpoint but the index page', () => {
    expect(repoeDatasets).toHaveLength(14)
    expect([...repoeDatasets].sort()).toEqual(
      Object.keys(repoe.endpoints)
        .filter(name => name !== 'index')
        .sort(),
    )
  })

  test('every RePoE endpoint has cacheTtlMs 0', () => {
    const settings = sourceSettings([repoe]).repoe
    expect(settings.cacheTtlMs).toBe(0)
    expect(settings).not.toHaveProperty('endpointCacheTtlMs')
  })

  test('the raw store accepts the 15 repoe pairs', () => {
    for (const name of Object.keys(repoe.endpoints)) {
      expect(() => {
        rawRegistry.check('repoe', name)
      }).not.toThrow()
    }
    expect(
      rawRegistry.entries.filter(entry => entry.source === 'repoe'),
    ).toHaveLength(15)
  })

  test('the index page is parsed as text', () => {
    expect(
      parseSourceBody(
        repoe,
        'index',
        raw('<title>PoE2 version 0.5.5.10</title>'),
      ).data,
    ).toBe('<title>PoE2 version 0.5.5.10</title>')
  })
})

describe('the repoe schemas', () => {
  test.each(repoeDatasets.filter(name => name !== 'stat_translations'))(
    'an empty %s fails its schema with no records',
    dataset => {
      expect(drift(dataset, {}).issues).toEqual([
        { path: [], message: 'no records' },
      ])
    },
  )

  test('an empty stat_translations fails its schema with no records', () => {
    expect(drift('stat_translations', []).issues).toEqual([
      { path: [], message: 'no records' },
    ])
  })

  test('an empty index page fails its schema', () => {
    expect(() => parseSourceBody(repoe, 'index', raw(''))).toThrow(
      SourceSchemaError,
    )
  })

  test('a mod without required_level fails naming the mod and the field', () => {
    const withoutLevel = Object.fromEntries(
      Object.entries(lifeMod).filter(([key]) => key !== 'required_level'),
    )
    const error = drift('mods', { IncreasedLife13: withoutLevel })
    expect(error.message).toContain('repoe mods')
    expect(error.message).toContain('IncreasedLife13.required_level')
  })

  test('a mod with an extra field passes and keeps it', () => {
    const { data } = parseSourceBody(
      repoe,
      'mods',
      raw({ IncreasedLife13: { ...lifeMod, new_in_1_0: true } }),
    )
    expect(data.IncreasedLife13).toMatchObject({ new_in_1_0: true })
  })

  test('a base whose tags is a string fails at its quoted key', () => {
    const error = drift('base_items', {
      'Metadata/Items/Rings/FourRing1': { item_class: 'Ring', tags: 'ring' },
    })
    expect(error.message).toContain('["Metadata/Items/Rings/FourRing1"].tags')
  })

  test('a mods_by_base level given as a string fails with the full path', () => {
    const error = drift('mods_by_base', {
      Rings: {
        'ring,default': {
          bases: ['Metadata/Items/Rings/FourRing1'],
          mods: { suffix: { FireResistance: { FireResist8: '82' } } },
        },
      },
    })
    expect(error.message).toContain(
      'Rings["ring,default"].mods.suffix.FireResistance.FireResist8',
    )
  })

  test('a translation with no variants fails at its English field', () => {
    const error = drift('stat_translations', [
      { ids: ['base_maximum_life'], English: [] },
    ])
    expect(error.message).toContain('[0].English')
  })

  test('a flavour text given as a number fails at its key', () => {
    expect(drift('flavour', { UniqueRing1: 7 }).message).toContain(
      'UniqueRing1',
    )
  })
})

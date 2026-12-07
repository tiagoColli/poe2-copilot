import { findRepoeLabel, renderMod, type Clock } from '@poe2/core'
import {
  readSnapshotEntries,
  type SnapshotFileEntry,
} from '@poe2/core/http-snapshots'
import { afterEach, describe, expect, test } from 'vitest'
import { SourceSchemaError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import { fixturePath } from './fixtures.ts'
import { repoe, repoeDatasets } from './repoe.ts'
import { repoeRecordEntries } from './repoe-fixtures.ts'
import { replayClient, type ReplayClient } from './test-replay.ts'

const files = repoeRecordEntries().map(entry => entry.file)

let opened: ReplayClient<'repoe'>[] = []

function skippingClock(): Clock {
  let now = Date.now()
  return {
    now: () => now,
    sleep: ms => {
      now += ms
      return Promise.resolve()
    },
  }
}

afterEach(async () => {
  await Promise.all(opened.map(client => client.close()))
  opened = []
})

async function replay(
  source: readonly string[] | readonly SnapshotFileEntry[] = files,
) {
  const client = await replayClient(source, {
    adapters: [repoe],
    clock: skippingClock(),
  })
  opened.push(client)
  return client
}

function withMods(
  entries: SnapshotFileEntry[],
  edit: (mods: Record<string, Record<string, unknown>>) => void,
): SnapshotFileEntry[] {
  return entries.map(entry => {
    if (!entry.snapshot.request.url.endsWith('/mods.min.json')) return entry
    const [response] = entry.snapshot.responses
    if (response === undefined) throw new Error('mods has no response')
    const mods = JSON.parse(
      Buffer.from(response.body, 'base64').toString('utf8'),
    ) as Record<string, Record<string, unknown>>
    edit(mods)
    return {
      ...entry,
      snapshot: {
        ...entry.snapshot,
        responses: [
          {
            ...response,
            body: Buffer.from(JSON.stringify(mods)).toString('base64'),
          },
        ],
      },
    }
  })
}

describe('the recorded RePoE export', () => {
  test('every recorded RePoE dataset parses with its schema', async () => {
    const { http } = await replay()
    for (const dataset of repoeDatasets) {
      const { data } = await fetchSource(http, repoe, dataset, {})
      expect(
        Array.isArray(data) ? data.length : Object.keys(data).length,
        dataset,
      ).toBeGreaterThan(0)
    }
  })

  test('the index page carries the label 0.5.5.10', async () => {
    const { http } = await replay()
    const { data } = await fetchSource(http, repoe, 'index', {})
    expect(findRepoeLabel(data)).toEqual({ ok: true, label: '0.5.5.10' })
  })

  test('mods fetched twice bypasses the cache and stores nothing', async () => {
    const { http, cacheStore } = await replay()
    const first = await fetchSource(http, repoe, 'mods', {})
    const second = await fetchSource(http, repoe, 'mods', {})
    expect([first.cache, second.cache]).toEqual(['bypass', 'bypass'])
    expect(cacheStore.size()).toBe(0)
  })

  test('a changed field type fails with repoe mods and IncreasedLife13.required_level in the message', async () => {
    const entries = withMods(
      await readSnapshotEntries(files.map(file => fixturePath(file))),
      mods => {
        const life = mods['IncreasedLife13']
        if (life === undefined) throw new Error('IncreasedLife13 is missing')
        life['required_level'] = '80'
      },
    )
    const { http } = await replay(entries)
    const error: unknown = await fetchSource(http, repoe, 'mods', {}).catch(
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect((error as Error).message).toContain('repoe mods')
    expect((error as Error).message).toContain('IncreasedLife13.required_level')
  })

  test('renderMod gives RePoE’s own text for every recorded item prefix and suffix mod', async () => {
    const { http } = await replay()
    const mods = (await fetchSource(http, repoe, 'mods', {})).data
    const translations = (
      await fetchSource(http, repoe, 'stat_translations', {})
    ).data
    const handlers = (await fetchSource(http, repoe, 'stat_value_handlers', {}))
      .data
    const checked = Object.entries(mods).filter(
      ([, mod]) =>
        mod.domain === 'item' &&
        (mod.generation_type === 'prefix' ||
          mod.generation_type === 'suffix') &&
        mod.text !== undefined,
    )
    expect(checked.length).toBeGreaterThan(100)
    const misses = checked
      .map(([modId, mod]) => ({
        modId,
        expected: mod.text,
        rendered: renderMod(mod.stats, translations, handlers),
      }))
      .filter(({ expected, rendered }) => rendered.text !== expected)
    expect(misses).toEqual([])
  })
})

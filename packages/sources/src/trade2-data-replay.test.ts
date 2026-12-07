import type { Clock } from '@poe2/core'
import {
  readSnapshotEntries,
  type SnapshotFileEntry,
} from '@poe2/core/http-snapshots'
import { afterEach, describe, expect, test } from 'vitest'
import { SourceSchemaError } from './errors.ts'
import { fetchSource } from './fetch.ts'
import { replayClient, type ReplayClient } from './test-replay.ts'
import { trade2Data, trade2DataDatasets } from './trade2-data.ts'
import { trade2DataRecordEntries } from './trade2-data-fixtures.ts'
import { fixturePath } from './fixtures.ts'

const files = trade2DataRecordEntries().map(entry => entry.file)

let opened: ReplayClient<'trade2-data'>[] = []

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
    adapters: [trade2Data],
    clock: skippingClock(),
  })
  opened.push(client)
  return client
}

type Group = { id: string; entries: { id?: string }[] }

async function bodyOf(dataset: string): Promise<{ result: Group[] }> {
  const entries = await readSnapshotEntries([
    fixturePath(`trade2-data/${dataset}.json`),
  ])
  const [response] = entries[0]?.snapshot.responses ?? []
  if (response === undefined) throw new Error(`${dataset} has no response`)
  return JSON.parse(Buffer.from(response.body, 'base64').toString('utf8')) as {
    result: Group[]
  }
}

describe('the recorded trade2-data bodies', () => {
  test('RP1: every recorded trade2-data dataset parses with its schema', async () => {
    const { http } = await replay()
    for (const dataset of trade2DataDatasets) {
      const { data, cache } = await fetchSource(http, trade2Data, dataset, {})
      expect(data.result.length, dataset).toBeGreaterThan(0)
      expect(cache).toBe('bypass')
    }
  })

  test('RP2: stats fetched twice stores nothing in the cache', async () => {
    const { http, cacheStore } = await replay()
    await fetchSource(http, trade2Data, 'stats', {})
    await fetchSource(http, trade2Data, 'stats', {})
    expect(cacheStore.size()).toBe(0)
  })

  test('RP3: a stats entry whose text is a number fails naming trade2-data stats and the entry path', async () => {
    const entries = await readSnapshotEntries(
      files.map(file => fixturePath(file)),
    )
    const edited = entries.map(entry => {
      if (!entry.snapshot.request.url.endsWith('/stats')) return entry
      const [response] = entry.snapshot.responses
      if (response === undefined) throw new Error('stats has no response')
      const body = JSON.parse(
        Buffer.from(response.body, 'base64').toString('utf8'),
      ) as { result: { entries: { text: unknown }[] }[] }
      const [first] = body.result[0]?.entries ?? []
      if (first === undefined) throw new Error('stats has no entry')
      first.text = 5
      const changed = Buffer.from(JSON.stringify(body)).toString('base64')
      return {
        ...entry,
        snapshot: {
          ...entry.snapshot,
          responses: [{ ...response, body: changed }],
        },
      }
    })
    const { http } = await replay(edited)
    const error: unknown = await fetchSource(
      http,
      trade2Data,
      'stats',
      {},
    ).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SourceSchemaError)
    expect((error as Error).message).toContain('trade2-data stats')
    expect((error as Error).message).toContain('result[0].entries[0].text')
  })

  test('RP4: the static fixture keeps a separator and an empty group', async () => {
    const { result } = await bodyOf('static')
    const entries = result.flatMap(group => group.entries)
    expect(entries.some(entry => entry.id === 'sep')).toBe(true)
    expect(result.some(group => group.entries.length === 0)).toBe(true)
  })

  test('RP4b: the stats fixture keeps a repeated id', async () => {
    const { result } = await bodyOf('stats')
    const ids = result.flatMap(group => group.entries.map(entry => entry.id))
    expect(new Set(ids).size).toBeLessThan(ids.length)
  })
})

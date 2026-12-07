import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isForbiddenUrl } from '@poe2/core'
import { snapshotFileProblems } from '@poe2/core/http-snapshots'
import { replayClient } from '@poe2/sources/testing'
import { SnapshotAgent } from 'undici'
import { describe, expect, test, vi } from 'vitest'
import { adapters } from './adapters.ts'
import { defineSource } from './define.ts'
import { fetchSource } from './fetch.ts'
import { fixturePath, fixturesDir, recordList } from './fixtures.ts'

const onDisk = globSync('**/*.json', { cwd: fixturesDir })
  .map(file => file.replaceAll('\\', '/'))
  .sort()

describe('committed fixtures', () => {
  test('there is at least one fixture', () => {
    expect(onDisk.length).toBeGreaterThanOrEqual(1)
  })

  test.each(onDisk)(
    'every committed fixture holds one 200 response and only allow-listed headers (%s)',
    file => {
      const parsed: unknown = JSON.parse(
        readFileSync(fixturePath(file), 'utf8'),
      )
      expect(snapshotFileProblems(parsed)).toEqual([])
    },
  )

  test('the fixtures on disk are exactly the record list', () => {
    expect(onDisk).toEqual(recordList.map(entry => entry.file).sort())
  })

  test.each(recordList)(
    'every record-list entry replays and matches its schema ($file)',
    async ({ adapter, endpoint, params, file }) => {
      const { http, close } = await replayClient(file, { adapters: [adapter] })
      try {
        const result = await fetchSource(http, adapter, endpoint, params)
        const ttl =
          adapter.endpoints[endpoint]?.cacheTtlMs ?? adapter.cacheTtlMs
        expect(result.cache).toBe(ttl === 0 ? 'bypass' : 'miss')
        expect(
          adapter.endpoints[endpoint]?.response.parse(result.data),
        ).toEqual(result.data)
      } finally {
        await close()
      }
    },
  )

  test.each(recordList)(
    'no recordList URL is a forum URL ($file)',
    ({ adapter, endpoint, params }) => {
      const definition = adapter.endpoints[endpoint]
      if (definition === undefined) throw new Error(`no endpoint ${endpoint}`)
      const url = definition.url(definition.params.parse(params))
      expect(isForbiddenUrl(url)).toBe(false)
    },
  )

  test('every adapter endpoint has a recordList entry, so the forum check covers it', () => {
    const declared = adapters.flatMap(adapter =>
      Object.keys(adapter.endpoints).map(
        endpoint => `${adapter.name}/${endpoint}`,
      ),
    )
    const recorded = new Set(
      recordList.map(({ adapter, endpoint }) => `${adapter.name}/${endpoint}`),
    )
    expect(declared.filter(key => !recorded.has(key))).toEqual([])
  })

  test('the playback agent is closed when the client cannot be built', async () => {
    const [entry] = recordList
    if (entry === undefined) throw new Error('the record list is empty')
    const unlimited = defineSource({
      ...entry.adapter,
      rateLimit: { rules: [] },
    })
    const close = vi.spyOn(SnapshotAgent.prototype, 'close')
    try {
      await expect(
        replayClient(entry.file, { adapters: [unlimited] }),
      ).rejects.toThrow('rateLimit needs at least one rule')
      expect(close).toHaveBeenCalledTimes(1)
    } finally {
      close.mockRestore()
    }
  })

  test('a fixture path uses the platform separator', () => {
    expect(fixturePath('a/b.json', 'root')).toBe(join('root', 'a', 'b.json'))
  })
})

import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { snapshotFileProblems } from '@poe2/core/http-snapshots'
import { replayClient } from '@poe2/sources/testing'
import { describe, expect, test } from 'vitest'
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
        expect(result.cache).toBe('miss')
        expect(
          adapter.endpoints[endpoint]?.response.parse(result.data),
        ).toEqual(result.data)
      } finally {
        await close()
      }
    },
  )

  test('a fixture path uses the platform separator', () => {
    expect(fixturePath('a/b.json', 'root')).toBe(join('root', 'a', 'b.json'))
  })
})

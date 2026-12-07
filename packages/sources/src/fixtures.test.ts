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
import {
  fixturePath,
  fixturesDir,
  recordList,
  trimOverview,
} from './fixtures.ts'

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

const trim = (page: unknown): unknown =>
  JSON.parse(trimOverview(Buffer.from(JSON.stringify(page))).toString('utf8'))

const line = (id: string) => ({ id, primaryValue: 1 })
const item = (id: string) => ({ id, name: id.toUpperCase() })
const core = { primary: 'divine', rates: { exalted: 372 }, items: [item('d')] }

describe('trimOverview', () => {
  test('trimOverview keeps the first 3 lines and only their items', () => {
    const page = {
      core,
      lines: ['a', 'b', 'c', 'd', 'e'].map(line),
      items: ['a', 'b', 'c', 'd', 'e', 'z'].map(item),
    }
    expect(trim(page)).toEqual({
      core,
      lines: ['a', 'b', 'c'].map(line),
      items: ['a', 'b', 'c'].map(item),
    })
  })

  test('kept items keep their own source order', () => {
    const page = {
      lines: ['a', 'b', 'c', 'd'].map(line),
      items: ['d', 'c', 'a', 'b'].map(item),
    }
    expect(trim(page)).toEqual({
      lines: ['a', 'b', 'c'].map(line),
      items: ['c', 'a', 'b'].map(item),
    })
  })

  test('fewer than 3 lines are all kept, with their items', () => {
    const page = { lines: ['a', 'b'].map(line), items: ['b', 'a'].map(item) }
    expect(trim(page)).toEqual(page)
  })

  test('an empty overview comes back unchanged', () => {
    const page = { core, lines: [], items: [] }
    expect(trim(page)).toEqual(page)
  })

  test('a unique overview keeps 3 lines and gets no items key', () => {
    const page = { core, lines: ['a', 'b', 'c', 'd', 'e'].map(line) }
    const trimmed = trim(page)
    expect(trimmed).toEqual({ core, lines: ['a', 'b', 'c'].map(line) })
    expect(Object.keys(trimmed as object)).toEqual(['core', 'lines'])
  })

  test('a body with only empty lines gets no key added', () => {
    expect(trim({ lines: [] })).toEqual({ lines: [] })
    expect(Object.keys(trim({ lines: [] }) as object)).toEqual(['lines'])
  })

  test('another top-level key is kept', () => {
    expect(trim({ foo: 1, lines: [line('a')] })).toEqual({
      foo: 1,
      lines: [line('a')],
    })
  })

  test.each([
    ['not JSON', 'oops'],
    ['lines not an array', '{"lines":{}}'],
    ['no lines', '{"core":{}}'],
    ['a JSON array', '[{"lines":[]}]'],
    ['null', 'null'],
  ])('a body that is %s throws not an overview', (_name, text) => {
    expect(() => trimOverview(Buffer.from(text))).toThrow('not an overview')
  })

  test('a kept line with no item is kept and no item is invented', () => {
    const page = { lines: ['a', 'b'].map(line), items: [item('a')] }
    expect(trim(page)).toEqual(page)
  })
})

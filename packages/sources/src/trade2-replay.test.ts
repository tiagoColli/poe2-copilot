import { readFileSync } from 'node:fs'
import type { Clock } from '@poe2/core'
import { expect, test } from 'vitest'
import { fetchSource } from './fetch.ts'
import { fixturePath } from './fixtures.ts'
import { TRADE2_FIXTURE_SEARCH } from './trade2-fixtures.ts'
import { replayClient } from './test-replay.ts'
import { trade2 } from './trade2.ts'
import { toListing } from './trade2-listing.ts'

function recordedSearchLeague(): string {
  const [entry] = JSON.parse(
    readFileSync(fixturePath('trade2/search.json'), 'utf8'),
  ) as { snapshot: { request: { url: string } } }[]
  if (entry === undefined) throw new Error('trade2/search.json is empty')
  const { pathname } = new URL(entry.snapshot.request.url)
  return decodeURIComponent(pathname.split('/').at(-1) ?? '')
}

function steppingClock(): Clock {
  let now = Date.now()
  return {
    now: () => now,
    sleep: ms => {
      now += ms
      return Promise.resolve()
    },
  }
}

test('the recorded search and fetch replay into listings', async () => {
  const client = await replayClient(
    ['trade2/search.json', 'trade2/fetch.json'],
    { adapters: [trade2], clock: steppingClock() },
  )
  try {
    const search = await fetchSource(client.http, trade2, 'search', {
      league: recordedSearchLeague(),
      body: TRADE2_FIXTURE_SEARCH,
    })
    expect(search.data.result.length).toBeGreaterThanOrEqual(1)
    const fetched = await fetchSource(client.http, trade2, 'fetch', {
      queryId: search.data.id,
      hashes: search.data.result.slice(0, 3),
    })
    const listings = fetched.data.result
      .filter(result => result !== null)
      .map(toListing)
    expect(listings.length).toBeGreaterThanOrEqual(1)
    for (const listing of listings) {
      expect(Number.isNaN(listing.indexedAt.getTime())).toBe(false)
      expect(listing.method).not.toBe('')
      expect(listing.mods.length).toBeGreaterThanOrEqual(1)
      for (const mod of listing.mods) {
        if (mod.statId !== null) {
          expect(mod.statId).toMatch(/^[a-z_]+\.stat_\d+$/)
        }
        expect(mod.text).not.toMatch(/\[|\]/)
      }
    }
  } finally {
    await client.close()
  }
})

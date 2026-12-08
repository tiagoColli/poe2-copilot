import { readFile } from 'node:fs/promises'
import type { Clock } from '@poe2/core'
import { afterEach, describe, expect, test } from 'vitest'
import { fetchSource } from './fetch.ts'
import {
  replayClient,
  treeFixtureFiles,
  type ReplayClient,
} from './test-replay.ts'
import { treeExport, treeTags } from './tree.ts'
import {
  TREE_FIXTURE_SHA,
  TREE_FIXTURE_TAG,
  treeRecordEntries,
} from './tree-fixtures.ts'

let opened: ReplayClient<'tree-tags' | 'tree-export'>[] = []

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

async function replay() {
  const client = await replayClient(treeFixtureFiles(), {
    adapters: [treeTags, treeExport],
    clock: skippingClock(),
  })
  opened.push(client)
  return client
}

describe('the recorded tree fixtures', () => {
  test('replays the three recorded files', async () => {
    const { http } = await replay()
    const { data: tags } = await fetchSource(http, treeTags, 'tags', {})
    expect(tags.find(tag => tag.name === TREE_FIXTURE_TAG)?.commit.sha).toBe(
      TREE_FIXTURE_SHA,
    )
    const { data: commit } = await fetchSource(http, treeTags, 'commit', {
      sha: TREE_FIXTURE_SHA,
    })
    expect(Date.parse(commit.committer.date)).not.toBeNaN()
    const { data } = await fetchSource(http, treeExport, 'data', {
      sha: TREE_FIXTURE_SHA,
    })
    expect(Object.keys(data.nodes).length).toBeGreaterThan(20)
    expect(data.edges.length).toBeGreaterThan(20)
    expect(data.nodes['18684']).toMatchObject({ name: 'Avatar of Fire' })
  })

  test('the recorded files are the ones the record list writes', () => {
    expect(treeRecordEntries().map(entry => `fixtures/${entry.file}`)).toEqual(
      treeFixtureFiles().map(file =>
        file.replaceAll('\\', '/').replace(/^.*\/fixtures\//, 'fixtures/'),
      ),
    )
  })

  test('no committer name or email is kept', async () => {
    for (const file of treeFixtureFiles()) {
      const text = await readFile(file, 'utf8')
      const decoded = Buffer.from(
        (JSON.parse(text) as { snapshot: { responses: { body: string }[] } }[])
          .flatMap(entry => entry.snapshot.responses)
          .map(response => response.body)
          .join(''),
        'base64',
      ).toString('utf8')
      expect(decoded).not.toMatch(/@[a-z0-9-]+\.[a-z]/i)
    }
  })

  test('the trimmed export is under 1 MB', async () => {
    const [, , data] = treeFixtureFiles()
    expect((await readFile(data ?? '')).length).toBeLessThan(1_000_000)
  })
})

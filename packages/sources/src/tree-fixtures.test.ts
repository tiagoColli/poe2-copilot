import { describe, expect, test } from 'vitest'
import { parseSourceBody } from './fetch.ts'
import { treeExport, treeTags } from './tree.ts'
import {
  scrubTreeCommit,
  TREE_FIXTURE_SHA,
  TREE_FIXTURE_TAG,
  treeRecordEntries,
  treeSeeds,
  trimTreeExport,
} from './tree-fixtures.ts'

type Json = Record<string, unknown>

const seeds = [
  treeSeeds.root,
  treeSeeds.keystone,
  treeSeeds.notable,
  treeSeeds.mastery,
  treeSeeds.jewelSocket,
  treeSeeds.jewelSocketNotable,
  treeSeeds.ascendancyStart,
  treeSeeds.unnamedAscendancy,
  ...treeSeeds.attributes,
  treeSeeds.multipleChoice,
  treeSeeds.free,
  treeSeeds.blightedNotable,
  treeSeeds.selfLoop,
]

function handMade(): { nodes: Json; edges: Json[] } & Json {
  const nodes: Json = {}
  for (const id of seeds) nodes[id] = { name: `node ${id}`, stats: [] }
  nodes['42761'] = { name: 'Oracle', ascendancyId: treeSeeds.ascendancy }
  nodes['900'] = { name: 'in ascendancy', ascendancyId: treeSeeds.ascendancy }
  nodes['901'] = { name: 'neighbour of seed' }
  nodes['902'] = { name: 'neighbour of neighbour' }
  nodes['903'] = { name: 'neighbour of ascendancy' }
  nodes['904'] = { name: 'far away' }
  return {
    tree: 'Default',
    classes: [{ ascendancies: [{ id: 'Druid1', name: 'Oracle' }] }],
    groups: { '1': {} },
    skillOverrides: { '1': {} },
    jewelSlots: [1],
    nodes,
    edges: [
      { from: 'root', to: 901 },
      { from: 901, to: 902 },
      { from: 900, to: 903 },
      { from: 902, to: 904 },
      { from: 904, to: 902 },
      { from: 35653, to: 35653 },
      { from: 18684, to: 17894, orbit: 1, orbitX: 2, orbitY: 3 },
    ],
  }
}

function trimmed(source: Json = handMade()): {
  nodes: Json
  edges: Json[]
} & Json {
  return JSON.parse(
    trimTreeExport(Buffer.from(JSON.stringify(source))).toString('utf8'),
  ) as { nodes: Json; edges: Json[] } & Json
}

describe('trimTreeExport', () => {
  test('the trimmed export keeps every seed and only edges between kept nodes', () => {
    const out = trimmed()
    expect(Object.keys(out.nodes).sort()).toEqual(
      [...seeds, '900', '901', '903'].sort(),
    )
    expect(out.edges).toEqual([
      { from: 'root', to: 901 },
      { from: 900, to: 903 },
      { from: 35653, to: 35653 },
      { from: 18684, to: 17894, orbit: 1, orbitX: 2, orbitY: 3 },
    ])
  })

  test('the trimmed export still parses with the data schema', () => {
    expect(() =>
      parseSourceBody(treeExport, 'data', {
        body: Buffer.from(JSON.stringify(trimmed())),
        fetchedAt: new Date(0),
        cache: 'bypass',
        url: 'the trimmed body',
      }),
    ).not.toThrow()
  })

  test('an export missing a seed throws naming it', () => {
    const source = handMade()
    delete source.nodes['18684']
    expect(() => trimmed(source)).toThrow('tree data: seed 18684 is missing')
  })

  test('an export with no node of the seed ascendancy throws', () => {
    const source = handMade()
    source.nodes['42761'] = { name: 'Oracle' }
    delete source.nodes['900']
    expect(() => trimmed(source)).toThrow('tree data: seed Druid1 is missing')
  })

  test('the layout keys are dropped and the classes kept', () => {
    const out = trimmed()
    expect(out).not.toHaveProperty('groups')
    expect(out).not.toHaveProperty('skillOverrides')
    expect(out).not.toHaveProperty('jewelSlots')
    expect(out.classes).toEqual(handMade().classes)
    expect(out.tree).toBe('Default')
  })
})

describe('scrubTreeCommit', () => {
  test('names and emails become redacted, the signature goes, the date stays', () => {
    const body = Buffer.from(
      JSON.stringify({
        sha: TREE_FIXTURE_SHA,
        author: {
          name: 'A B',
          email: 'a@b.test',
          date: '2026-01-01T00:00:00Z',
        },
        committer: {
          name: 'C D',
          email: 'c@d.test',
          date: '2026-06-15T23:50:47Z',
        },
        verification: { verified: false, signature: 'x' },
      }),
    )
    expect(JSON.parse(scrubTreeCommit(body).toString('utf8'))).toEqual({
      sha: TREE_FIXTURE_SHA,
      author: {
        name: 'redacted',
        email: 'redacted',
        date: '2026-01-01T00:00:00Z',
      },
      committer: {
        name: 'redacted',
        email: 'redacted',
        date: '2026-06-15T23:50:47Z',
      },
    })
  })
})

describe('treeRecordEntries', () => {
  test('treeRecordEntries records tags, the tag’s commit and the trimmed export', () => {
    const [tags, commit, data] = treeRecordEntries()
    expect(tags).toMatchObject({
      adapter: treeTags,
      endpoint: 'tags',
      file: 'tree/tags.json',
    })
    expect(commit).toMatchObject({
      adapter: treeTags,
      endpoint: 'commit',
      file: 'tree/commit.json',
      after: { endpoint: 'tags' },
      scrub: scrubTreeCommit,
    })
    expect(data).toMatchObject({
      adapter: treeExport,
      endpoint: 'data',
      params: { sha: TREE_FIXTURE_SHA },
      file: 'tree/data.json',
      trim: trimTreeExport,
    })
  })

  test('the commit params come from the tags list', () => {
    const after = treeRecordEntries()[1]?.after
    const tags = [{ name: TREE_FIXTURE_TAG, commit: { sha: TREE_FIXTURE_SHA } }]
    expect(after?.params(tags)).toEqual({ sha: TREE_FIXTURE_SHA })
  })

  test('the record fails when the fixture tag points at another commit', () => {
    const after = treeRecordEntries()[1]?.after
    const moved = [{ name: TREE_FIXTURE_TAG, commit: { sha: 'f'.repeat(40) } }]
    expect(() => after?.params(moved)).toThrow('no longer points at')
    expect(() => after?.params([])).toThrow('no longer points at')
  })
})

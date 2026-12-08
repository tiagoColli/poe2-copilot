import { describe, expect, test } from 'vitest'
import { SourceSchemaError } from './errors.ts'
import { parseSourceBody, type SourceRaw } from './fetch.ts'
import { rawRegistry } from './raw-datasets.ts'
import { treeExport, treeTags } from './tree.ts'

const SHA = '1e9eb2d8c1946398c3aaaacfbaead5c75c0d1fa6'

function raw(body: unknown): SourceRaw {
  return {
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    fetchedAt: new Date(0),
    cache: 'bypass',
    url: 'https://example.test/',
  }
}

function drift(
  run: (body: SourceRaw) => unknown,
  body: unknown,
): SourceSchemaError {
  try {
    run(raw(body))
  } catch (error) {
    if (error instanceof SourceSchemaError) return error
    throw error
  }
  throw new Error('expected the body to fail its schema')
}

const parseData = (body: SourceRaw) => parseSourceBody(treeExport, 'data', body)
const parseTags = (body: SourceRaw) => parseSourceBody(treeTags, 'tags', body)
const parseCommit = (body: SourceRaw) =>
  parseSourceBody(treeTags, 'commit', body)

const node = { name: 'Avatar of Fire', stats: ['x'], isKeystone: true }
const exportBody = {
  nodes: { '18684': node },
  edges: [{ from: 18684, to: 18684 }],
  classes: [{ ascendancies: [{ id: 'Druid1', name: 'Oracle' }] }],
}

describe('the tree adapters', () => {
  test('the tag list, commit and data URLs name the repository and the sha', () => {
    expect(treeTags.endpoints.tags.url({})).toBe(
      'https://api.github.com/repos/grindinggear/poe2-skilltree-export/tags?per_page=100',
    )
    expect(treeTags.endpoints.commit.url({ sha: SHA })).toBe(
      `https://api.github.com/repos/grindinggear/poe2-skilltree-export/git/commits/${SHA}`,
    )
    expect(treeExport.endpoints.data.url({ sha: SHA })).toBe(
      `https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/${SHA}/data.json`,
    )
  })

  test('the raw store accepts the three tree datasets', () => {
    for (const [source, kind] of [
      ['tree-tags', 'tags'],
      ['tree-tags', 'commit'],
      ['tree-export', 'data'],
    ] as const) {
      expect(() => {
        rawRegistry.check(source, kind)
      }).not.toThrow()
    }
  })

  test('both tree sources are never cached', () => {
    expect(treeTags.cacheTtlMs).toBe(0)
    expect(treeExport.cacheTtlMs).toBe(0)
  })

  test.each(['../main', 'abc', `${SHA}0`, SHA.toUpperCase(), ''])(
    'a sha param of %j is refused before any request',
    value => {
      expect(
        treeExport.endpoints.data.params.safeParse({ sha: value }).success,
      ).toBe(false)
      expect(
        treeTags.endpoints.commit.params.safeParse({ sha: value }).success,
      ).toBe(false)
    },
  )
})

describe('the tree schemas', () => {
  test('an export with one node, one edge and one class parses', () => {
    expect(parseData(raw(exportBody)).data.nodes['18684']).toMatchObject(node)
  })

  test('a node with no name and no stats parses (root)', () => {
    const { data } = parseData(raw({ ...exportBody, nodes: { root: {} } }))
    expect(data.nodes['root']).toEqual({})
  })

  test('data: a node whose stats is not a list fails with its path', () => {
    const error = drift(parseData, {
      ...exportBody,
      nodes: { '18684': { ...node, stats: 'x' } },
    })
    expect(error.issues[0]?.path).toEqual(['nodes', '18684', 'stats'])
    expect(error.message).toContain('nodes["18684"].stats')
  })

  test('no nodes fails with no records', () => {
    expect(drift(parseData, { ...exportBody, nodes: {} }).issues).toEqual([
      { path: ['nodes'], message: 'no records' },
    ])
  })

  test('an empty object fails at nodes', () => {
    expect(drift(parseData, {}).issues[0]?.path).toEqual(['nodes'])
  })

  test('no edges fails with no edges', () => {
    expect(drift(parseData, { ...exportBody, edges: [] }).issues).toEqual([
      { path: ['edges'], message: 'no edges' },
    ])
  })

  test('an edge from root to a number parses', () => {
    const { data } = parseData(
      raw({ ...exportBody, edges: [{ from: 'root', to: 50459 }] }),
    )
    expect(data.edges[0]).toEqual({ from: 'root', to: 50459 })
  })

  test('a node with an unknown flag and extra fields parses and keeps them', () => {
    const { data } = parseData(
      raw({
        ...exportBody,
        nodes: { '1': { ...node, isNewThing: true, orbit: 3 } },
      }),
    )
    expect(data.nodes['1']).toMatchObject({ isNewThing: true, orbit: 3 })
  })

  test('an ascendancy with a null name parses', () => {
    expect(() =>
      parseData(
        raw({
          ...exportBody,
          classes: [{ ascendancies: [{ id: 'Ranger2', name: null }] }],
        }),
      ),
    ).not.toThrow()
  })

  test('a body that is not JSON fails as body is not valid JSON', () => {
    expect(drift(parseData, 'not json').issues).toEqual([
      { path: [], message: 'body is not valid JSON' },
    ])
  })

  test('a tag with no commit fails at 0.commit', () => {
    expect(drift(parseTags, [{ name: '0.5.2' }]).issues[0]?.path).toEqual([
      0,
      'commit',
    ])
  })

  test('a tag whose commit sha is not a sha fails at 0.commit.sha', () => {
    expect(
      drift(parseTags, [{ name: '0.5.2', commit: { sha: 'xyz' } }]).issues[0]
        ?.path,
    ).toEqual([0, 'commit', 'sha'])
  })

  test('a commit whose date is not a date fails at committer.date', () => {
    expect(
      drift(parseCommit, { committer: { date: 'yesterday' } }).issues[0]?.path,
    ).toEqual(['committer', 'date'])
  })

  test('a commit with an offset date parses', () => {
    expect(
      parseCommit(raw({ committer: { date: '2026-06-15T23:50:47Z' } })).data
        .committer.date,
    ).toBe('2026-06-15T23:50:47Z')
  })
})

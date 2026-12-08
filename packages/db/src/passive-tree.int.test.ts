import { randomUUID } from 'node:crypto'
import { createLogger } from '@poe2/core'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'
import { createDb, type DbHandle } from './client.ts'
import { ensureGameVersion } from './game-versions.ts'
import {
  REFRESH_TREE,
  treeDataVersion,
  treeNeighbours,
  treeNode,
  treeNodesByName,
} from './passive-tree.ts'
import { importCurrent } from './reference.ts'
import { migrateDatabase } from './migrate.ts'
import {
  gameVersions,
  ingestRuns,
  refTreeEdges,
  refTreeNodes,
} from './schema/index.ts'
import {
  createScratchDatabase,
  DROP_DATABASE_MS,
  type ScratchDatabase,
} from './test-scratch-db.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let scratch: ScratchDatabase | undefined
let handle: DbHandle

beforeAll(async () => {
  scratch = await createScratchDatabase()
  await migrateDatabase(scratch.url)
  handle = createDb(scratch.url)
})

afterAll(async () => {
  try {
    await (handle as DbHandle | undefined)?.close()
  } finally {
    await scratch?.drop()
  }
}, DROP_DATABASE_MS)

const log = createLogger(
  { level: 'silent', nodeEnv: 'test', secrets: {} },
  undefined,
)

function node(
  nodeId: string,
  fields: Record<string, unknown> = {},
): { nodeId: string; data: object } {
  return {
    nodeId,
    data: {
      name: nodeId,
      searchName: nodeId,
      stats: [],
      kind: 'normal',
      flags: [],
      ascendancyId: null,
      ascendancyName: null,
      record: { id: `record-${nodeId}` },
      ...fields,
    },
  }
}

const nodes = [
  node('root', { name: '', searchName: '' }),
  node('18684', {
    name: 'Avatar of Fire',
    searchName: 'Avatar of Fire',
    kind: 'keystone',
    flags: ['isKeystone'],
    stats: ['a', 'b'],
    ascendancyId: 'Druid1',
    ascendancyName: 'Oracle',
  }),
  node('55190', {
    name: '[Jewel] Socket',
    searchName: 'Jewel Socket',
    kind: 'jewel_socket',
  }),
  node('722', { name: 'Attribute', searchName: 'Attribute' }),
  node('1140', { name: 'Attribute', searchName: 'Attribute' }),
  node('1200', { name: 'Attribute', searchName: 'Attribute' }),
  node('35653'),
  node('35654'),
  { nodeId: 'bare', data: {} },
]

const edges = [
  { fromId: 'root', toId: '35653', data: {} },
  { fromId: '35653', toId: '35653', data: {} },
  { fromId: '35653', toId: '35654', data: {} },
  { fromId: '35654', toId: '35653', data: {} },
  { fromId: '35653', toId: '999999', data: {} },
  { fromId: 'bare', toId: '722', data: {} },
]

beforeEach(async () => {
  const { db } = handle
  await importCurrent(db, refTreeNodes, nodes)
  await importCurrent(db, refTreeEdges, edges)
})

describe('the passive tree queries', () => {
  test('treeNode returns the node or undefined', async () => {
    const found = await treeNode(handle.db, '18684')
    expect(found).toEqual({
      nodeId: '18684',
      name: 'Avatar of Fire',
      searchName: 'Avatar of Fire',
      stats: ['a', 'b'],
      kind: 'keystone',
      flags: ['isKeystone'],
      ascendancyId: 'Druid1',
      ascendancyName: 'Oracle',
      record: { id: 'record-18684' },
    })
    expect(await treeNode(handle.db, '999999')).toBeUndefined()
  })

  test('treeNodesByName matches the markup-free name, case-insensitive, in id order', async () => {
    const names = async (name: string) =>
      (await treeNodesByName(handle.db, name)).map(found => found.nodeId)
    expect(await names('attribute')).toEqual(['1140', '1200', '722'])
    expect(await names('[Jewel] Socket')).toEqual(['55190'])
    expect(await names('jewel socket')).toEqual(['55190'])
    expect(await names('')).toEqual([])
    expect(await names('   ')).toEqual([])
    expect(await names('Avatar')).toEqual([])
  })

  test('treeNeighbours lists both directions once and drops ids with no node', async () => {
    const ids = async (nodeId: string) =>
      (await treeNeighbours(handle.db, nodeId))?.map(found => found.nodeId)
    expect(await ids('35653')).toEqual(['35653', '35654', 'root'])
    expect(await ids('root')).toEqual(['35653'])
    expect(await ids('722')).toEqual(['bare'])
    expect(await ids('999999')).toBeUndefined()
  })

  test('a row without kind, stats or name reads as a normal, empty node', async () => {
    expect(await treeNode(handle.db, 'bare')).toEqual({
      nodeId: 'bare',
      name: '',
      searchName: '',
      stats: [],
      kind: 'normal',
      flags: [],
      ascendancyId: null,
      ascendancyName: null,
      record: null,
    })
  })
})

describe('treeDataVersion', () => {
  const T0 = Date.UTC(2026, 5, 1)
  let at = 0

  async function run(
    sourceVersion: string | null,
    status: 'succeeded' | 'failed',
    job = REFRESH_TREE,
  ): Promise<void> {
    at += 1
    const startedAt = new Date(T0 + at * 60_000)
    await handle.db.insert(ingestRuns).values({
      jobId: randomUUID(),
      job,
      source: 'tree-export',
      trigger: 'cron',
      status,
      attempt: 1,
      startedAt,
      finishedAt: startedAt,
      expiresAt: new Date(startedAt.getTime() + 60_000),
      sourceVersion,
    })
  }

  async function version(label: string, day: number): Promise<void> {
    await ensureGameVersion(handle.db, label, {
      releasedAt: new Date(Date.UTC(2026, 5, day)),
      estimated: true,
      log,
    })
  }

  beforeEach(async () => {
    await handle.db.delete(ingestRuns)
    await handle.db.delete(gameVersions)
    at = 0
  })

  test('with no refresh-tree run it is undefined', async () => {
    expect(await treeDataVersion(handle.db)).toBeUndefined()
    await run('0.5.2', 'succeeded', 'another-job')
    expect(await treeDataVersion(handle.db)).toBeUndefined()
  })

  test('treeDataVersion reports the last imported tag and whether it is behind', async () => {
    await version('0.5.2', 1)
    await version('0.5.5', 2)
    await run('0.5.2', 'succeeded')
    expect(await treeDataVersion(handle.db)).toEqual({
      treeVersion: '0.5.2',
      gameVersion: '0.5.2',
      newestKnown: '0.5.5',
      behind: true,
    })
  })

  test('a failed run is ignored', async () => {
    await run('0.5.2', 'succeeded')
    await run('1.0', 'failed')
    expect((await treeDataVersion(handle.db))?.treeVersion).toBe('0.5.2')
  })

  test('a version added later shows up without a new run', async () => {
    await version('0.5.2', 1)
    await run('0.5.2', 'succeeded')
    expect(await treeDataVersion(handle.db)).toMatchObject({
      newestKnown: '0.5.2',
      behind: false,
    })
    await version('1.0.0', 3)
    expect(await treeDataVersion(handle.db)).toMatchObject({
      newestKnown: '1.0.0',
      behind: true,
    })
  })

  test('the latest of several successful runs wins', async () => {
    await run('0.5.0', 'succeeded')
    await run('0.5.1', 'succeeded')
    await run('0.5.2', 'succeeded')
    expect((await treeDataVersion(handle.db))?.treeVersion).toBe('0.5.2')
  })

  test('a build tag maps to its game version and is not behind itself', async () => {
    await version('0.5.5', 1)
    await version('1.0.0', 2)
    await run('1.0.0b', 'succeeded')
    expect(await treeDataVersion(handle.db)).toEqual({
      treeVersion: '1.0.0b',
      gameVersion: '1.0.0',
      newestKnown: '1.0.0',
      behind: false,
    })
  })
})

import { z } from 'zod'
import { recordEntry, recordEntryAfter, type RecordEntry } from './fixtures.ts'
import { treeExport, treeTags } from './tree.ts'

export const TREE_FIXTURE_TAG = '0.5.2'
export const TREE_FIXTURE_SHA = '1e9eb2d8c1946398c3aaaacfbaead5c75c0d1fa6'

/** The nodes the tree fixture keeps, each for a case the importer must handle. */
export const treeSeeds = {
  root: 'root',
  keystone: '18684',
  notable: '17894',
  mastery: '58058',
  jewelSocket: '55190',
  jewelSocketNotable: '17788',
  ascendancyStart: '42761',
  ascendancy: 'Druid1',
  unnamedAscendancy: '41311',
  attributes: ['722', '1140', '1200'],
  multipleChoice: '60287',
  free: '9988',
  blightedNotable: '37846',
  selfLoop: '35653',
}

const DROPPED_KEYS = ['groups', 'skillOverrides', 'jewelSlots']

const REDACTED = 'redacted'

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readJson(what: string, body: Buffer): Json {
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    throw new Error(`${what}: the body is not valid JSON`)
  }
  if (!isRecord(parsed)) throw new Error(`${what}: the body is not an object`)
  return parsed
}

const exportShape = z.object({
  nodes: z.record(
    z.string(),
    z.looseObject({ ascendancyId: z.unknown().optional() }),
  ),
  edges: z.array(
    z.looseObject({
      from: z.union([z.int(), z.string()]),
      to: z.union([z.int(), z.string()]),
    }),
  ),
})

function seedIds(): string[] {
  const {
    root,
    keystone,
    notable,
    mastery,
    jewelSocket,
    jewelSocketNotable,
    ascendancyStart,
    unnamedAscendancy,
    attributes,
    multipleChoice,
    free,
    blightedNotable,
    selfLoop,
  } = treeSeeds
  return [
    root,
    keystone,
    notable,
    mastery,
    jewelSocket,
    jewelSocketNotable,
    ascendancyStart,
    unnamedAscendancy,
    ...attributes,
    multipleChoice,
    free,
    blightedNotable,
    selfLoop,
  ]
}

/**
 * Keeps the seed nodes, every node of the seed ascendancy and their one-hop
 * neighbours, with the edges between kept nodes. Drops the layout keys.
 */
export function trimTreeExport(body: Buffer): Buffer {
  const raw = readJson('tree data', body)
  const { nodes, edges } = exportShape.parse(raw)
  const seeds = new Set(seedIds())
  for (const seed of seeds) {
    if (!Object.hasOwn(nodes, seed)) {
      throw new Error(`tree data: seed ${seed} is missing`)
    }
  }
  const inAscendancy = Object.keys(nodes).filter(
    id => nodes[id]?.ascendancyId === treeSeeds.ascendancy,
  )
  if (inAscendancy.length === 0) {
    throw new Error(`tree data: seed ${treeSeeds.ascendancy} is missing`)
  }
  const kept = new Set([...seeds, ...inAscendancy])
  for (const edge of edges) {
    const from = String(edge.from)
    const to = String(edge.to)
    if (seeds.has(from) || inAscendancy.includes(from)) kept.add(to)
    if (seeds.has(to) || inAscendancy.includes(to)) kept.add(from)
  }
  const keptNodes = Object.fromEntries(
    Object.entries(raw['nodes'] as Json).filter(([id]) => kept.has(id)),
  )
  const keptEdges = (raw['edges'] as Json[]).filter(
    edge => kept.has(String(edge['from'])) && kept.has(String(edge['to'])),
  )
  const trimmed = Object.fromEntries(
    Object.entries(raw).filter(([key]) => !DROPPED_KEYS.includes(key)),
  )
  return Buffer.from(
    JSON.stringify({ ...trimmed, nodes: keptNodes, edges: keptEdges }),
  )
}

function redact(person: unknown): unknown {
  if (!isRecord(person)) return person
  return {
    ...person,
    ...(Object.hasOwn(person, 'name') ? { name: REDACTED } : {}),
    ...(Object.hasOwn(person, 'email') ? { email: REDACTED } : {}),
  }
}

/** Replaces the names and emails of a commit answer and drops its signature. */
export function scrubTreeCommit(body: Buffer): Buffer {
  const commit = Object.fromEntries(
    Object.entries(readJson('tree commit', body)).filter(
      ([key]) => key !== 'verification',
    ),
  )
  return Buffer.from(
    JSON.stringify({
      ...commit,
      ...(Object.hasOwn(commit, 'author')
        ? { author: redact(commit['author']) }
        : {}),
      ...(Object.hasOwn(commit, 'committer')
        ? { committer: redact(commit['committer']) }
        : {}),
    }),
  )
}

export function fixtureTagSha(
  tags: readonly { name: string; commit: { sha: string } }[],
): string {
  const tag = tags.find(each => each.name === TREE_FIXTURE_TAG)
  if (tag?.commit.sha !== TREE_FIXTURE_SHA) {
    throw new Error(
      `tag ${TREE_FIXTURE_TAG} no longer points at ${TREE_FIXTURE_SHA}: change TREE_FIXTURE_SHA and record again`,
    )
  }
  return tag.commit.sha
}

/** The tree record list: the tags, the fixture tag's commit, its trimmed export. */
export function treeRecordEntries(): RecordEntry[] {
  return [
    recordEntry(treeTags, 'tags', {}, 'tree/tags.json'),
    recordEntryAfter(
      treeTags,
      'commit',
      'tags',
      tags => ({ sha: fixtureTagSha(tags) }),
      'tree/commit.json',
      { scrub: scrubTreeCommit },
    ),
    {
      ...recordEntry(
        treeExport,
        'data',
        { sha: TREE_FIXTURE_SHA },
        'tree/data.json',
      ),
      trim: trimTreeExport,
    },
  ]
}

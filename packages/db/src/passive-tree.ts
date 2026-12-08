import { parseGameVersion, stripMarkup, treeLag } from '@poe2/core'
import { eq, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { runHealth } from './ingest-runs.ts'
import { gameVersions } from './schema/game-versions.ts'
import { refTreeNodes } from './schema/ref-tree-nodes.ts'

/** The job that imports the passive tree. */
export const REFRESH_TREE = 'refresh-tree'

export type TreeNode = {
  nodeId: string
  name: string
  searchName: string
  stats: string[]
  kind: string
  flags: string[]
  ascendancyId: string | null
  ascendancyName: string | null
  record: unknown
}

export type TreeDataVersion = {
  treeVersion: string
  gameVersion: string
  newestKnown: string | null
  behind: boolean
}

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, fallback: string): string
function text(value: unknown, fallback: null): string | null
function text(value: unknown, fallback: string | null): string | null {
  return typeof value === 'string' ? value : fallback
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((each): each is string => typeof each === 'string')
    : []
}

function toTreeNode(nodeId: string, data: unknown): TreeNode {
  const fields = isRecord(data) ? data : {}
  return {
    nodeId,
    name: text(fields['name'], ''),
    searchName: text(fields['searchName'], ''),
    stats: strings(fields['stats']),
    kind: text(fields['kind'], 'normal'),
    flags: strings(fields['flags']),
    ascendancyId: text(fields['ascendancyId'], null),
    ascendancyName: text(fields['ascendancyName'], null),
    record: fields['record'] ?? null,
  }
}

const columns = { nodeId: refTreeNodes.nodeId, data: refTreeNodes.data }

const inIdOrder = sql`${refTreeNodes.nodeId} collate "C"`

/** A passive tree node by its id, or undefined when the tree has none. */
export async function treeNode(
  db: Db,
  nodeId: string,
): Promise<TreeNode | undefined> {
  const [row] = await db
    .select(columns)
    .from(refTreeNodes)
    .where(eq(refTreeNodes.nodeId, nodeId))
  return row === undefined ? undefined : toTreeNode(row.nodeId, row.data)
}

/**
 * The nodes whose name, without markup, equals the given name apart from
 * case, in id order. Partial names match nothing.
 */
export async function treeNodesByName(
  db: Db,
  name: string,
): Promise<TreeNode[]> {
  const wanted = stripMarkup(name).trim()
  if (wanted === '') return []
  const rows = await db
    .select(columns)
    .from(refTreeNodes)
    .where(sql`lower(${refTreeNodes.data}->>'searchName') = lower(${wanted})`)
    .orderBy(inIdOrder)
  return rows.map(row => toTreeNode(row.nodeId, row.data))
}

/**
 * The nodes on the other end of every edge of a node, in either direction,
 * once each and in id order. Undefined for an unknown node. An edge to an id
 * with no node leaves that id out.
 */
export async function treeNeighbours(
  db: Db,
  nodeId: string,
): Promise<TreeNode[] | undefined> {
  if ((await treeNode(db, nodeId)) === undefined) return undefined
  const rows = await db
    .select(columns)
    .from(refTreeNodes)
    .where(
      sql`${refTreeNodes.nodeId} in (
        select to_id from ref_tree_edges where from_id = ${nodeId}
        union
        select from_id from ref_tree_edges where to_id = ${nodeId}
      )`,
    )
    .orderBy(inIdOrder)
  return rows.map(row => toTreeNode(row.nodeId, row.data))
}

/**
 * The tag of the last successful tree import and how it compares with the
 * newest game version known now. Undefined before the first success. The lag
 * is worked out here, never stored.
 */
export async function treeDataVersion(
  db: Db,
): Promise<TreeDataVersion | undefined> {
  const health = await runHealth(db, { now: new Date(), job: REFRESH_TREE })
  const treeVersion = health.find(row => row.dataset === null)?.lastSuccess
    ?.sourceVersion
  if (treeVersion === undefined || treeVersion === null) return undefined
  const { version: gameVersion } = parseGameVersion(treeVersion)
  const known = await db
    .select({ version: gameVersions.version })
    .from(gameVersions)
  const lag = treeLag(
    gameVersion,
    known.map(row => row.version),
  )
  return { treeVersion, gameVersion, ...lag }
}

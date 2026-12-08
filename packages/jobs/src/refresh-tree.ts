import { pickTreeTag, treeLag, treeLagMessage } from '@poe2/core'
import {
  ensureGameVersion,
  gameVersions,
  importCurrent,
  ReferenceDataError,
  REFRESH_TREE,
  runHealth,
} from '@poe2/db'
import { treeExport, treeTags } from '@poe2/sources'
import { z } from 'zod'
import { isFinalFailure } from './dataset-runs.ts'
import { defineJob, FinalJobError, type JobContext } from './define.ts'
import { treeRows, treeTables } from './tree-rows.ts'

const TAGS_PAGE = 100

type PickedTag = { tag: string; sha: string }

async function pickTag(ctx: JobContext): Promise<PickedTag> {
  const { data: tags } = await ctx.sources.fetch(treeTags, 'tags', {})
  if (tags.length >= TAGS_PAGE) {
    await ctx.run.event(
      'warn',
      'tags',
      `tags list may be cut at ${String(TAGS_PAGE)}`,
      { count: tags.length },
    )
  }
  const picked = pickTreeTag(tags.map(tag => tag.name))
  if (!picked.ok) throw new ReferenceDataError(`tree tags: ${picked.reason}`)
  if (picked.skipped.length > 0) {
    await ctx.run.event(
      'info',
      'tags',
      `skipped tags: ${picked.skipped.map(skip => skip.name).join(', ')}`,
      { skipped: picked.skipped },
    )
  }
  const found = tags.find(tag => tag.name === picked.tag)
  if (found === undefined) throw new Error(`tag ${picked.tag} disappeared`)
  return { tag: picked.tag, sha: found.commit.sha }
}

async function lastSuccessHash(ctx: JobContext): Promise<string | undefined> {
  const health = await runHealth(ctx.db, {
    now: new Date(),
    job: REFRESH_TREE,
  })
  return (
    health.find(row => row.dataset === null)?.lastSuccess?.rawHash ?? undefined
  )
}

async function recordVersion(
  ctx: JobContext,
  { tag, sha }: PickedTag,
): Promise<void> {
  const { data: commit } = await ctx.sources.fetch(treeTags, 'commit', { sha })
  const releasedAt = new Date(commit.committer.date)
  const version = await ensureGameVersion(ctx.db, tag, {
    releasedAt,
    estimated: true,
    log: ctx.logger,
  })
  await ctx.run.event(
    'info',
    'version',
    `game version ${version.gameVersion.version} ${version.outcome}`,
    {
      label: tag,
      version: version.gameVersion.version,
      outcome: version.outcome,
      releasedAt: version.gameVersion.releasedAt.toISOString(),
    },
  )
  const known = await ctx.db
    .select({ version: gameVersions.version })
    .from(gameVersions)
  const { newestKnown, behind } = treeLag(
    version.parsed.version,
    known.map(row => row.version),
  )
  if (behind && newestKnown !== null) {
    await ctx.run.event('warn', 'version', treeLagMessage(tag, newestKnown), {
      tag,
      treeVersion: version.parsed.version,
      newestKnown,
    })
  }
}

async function refresh(ctx: JobContext): Promise<void> {
  const picked = await pickTag(ctx)
  const raw = await ctx.sources.fetchRaw(treeExport, 'data', {
    sha: picked.sha,
  })
  const hash = await ctx.rawStore.put(
    treeExport.name,
    'data',
    picked.tag,
    raw.body,
    { contentType: raw.contentType ?? 'application/json' },
  )
  ctx.run.setRawHash(hash)
  ctx.run.setLabel(picked.tag)
  await recordVersion(ctx, picked)
  if (hash === (await lastSuccessHash(ctx))) {
    await ctx.run.event('info', 'import', 'no change', { rawHash: hash })
    return
  }
  const { data } = ctx.sources.parse(treeExport, 'data', raw)
  const { nodes, edges } = treeRows(data)
  const imported = {
    nodes: await importCurrent(ctx.db, treeTables.nodes, nodes),
    edges: await importCurrent(ctx.db, treeTables.edges, edges),
  }
  const counts = {
    fetched: nodes.length + edges.length,
    upserted: imported.nodes.upserted + imported.edges.upserted,
    deleted: imported.nodes.deleted + imported.edges.deleted,
  }
  ctx.run.count(counts)
  await ctx.run.event(
    'info',
    'import',
    `nodes: ${String(imported.nodes.upserted)} upserted, ${String(imported.nodes.deleted)} deleted; edges: ${String(imported.edges.upserted)} upserted, ${String(imported.edges.deleted)} deleted`,
    { nodes: imported.nodes, edges: imported.edges },
  )
}

async function run(ctx: JobContext): Promise<void> {
  try {
    await refresh(ctx)
  } catch (error) {
    if (isFinalFailure(error)) {
      const message = error instanceof Error ? error.message : 'final failure'
      throw new FinalJobError(message, { cause: error })
    }
    throw error
  }
}

/**
 * Imports the passive tree of the newest release tag into `ref_tree_nodes`
 * and `ref_tree_edges`. The version and its lag are recorded before the hash
 * check, so a new tag or a newer known version shows even when the bytes did
 * not change. `refresh-reference` sends it daily; it can be run alone.
 */
export const refreshTree = defineJob({
  name: REFRESH_TREE,
  description: 'Import the passive skill tree of the newest release tag',
  data: z.object({}),
  source: treeExport.name,
  handler: (_data, ctx) => run(ctx),
})

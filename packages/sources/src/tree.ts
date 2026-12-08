import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const REPO = 'grindinggear/poe2-skilltree-export'
const SHA = /^[0-9a-f]{40}$/

const sha = z.object({ sha: z.string().regex(SHA) })

const rateLimit = { rules: [{ hits: 2, periodS: 1, restrictS: 0 }] }

function records<T extends z.ZodType>(value: T) {
  return z
    .record(z.string(), value)
    .refine(found => Object.keys(found).length > 0, { error: 'no records' })
}

const node = z.looseObject({
  name: z.string().optional(),
  stats: z.array(z.string()).optional(),
  ascendancyId: z.string().nullable().optional(),
  isKeystone: z.boolean().optional(),
  isNotable: z.boolean().optional(),
  isMastery: z.boolean().optional(),
  isJewelSocket: z.boolean().optional(),
  isAscendancyStart: z.boolean().optional(),
  isGenericAttribute: z.boolean().optional(),
})

const edge = z.looseObject({
  from: z.union([z.int(), z.string()]),
  to: z.union([z.int(), z.string()]),
})

const exportSchema = z.looseObject({
  nodes: records(node),
  edges: z.array(edge).min(1, { error: 'no edges' }),
  classes: z.array(
    z.looseObject({
      ascendancies: z
        .array(z.looseObject({ id: z.string(), name: z.string().nullable() }))
        .optional(),
    }),
  ),
})

export type TreeExport = z.output<typeof exportSchema>

/** The release tags of the passive tree export repository, with their commits. */
export const treeTags = defineSource({
  name: 'tree-tags',
  origin: 'https://api.github.com',
  rateLimit,
  cacheTtlMs: 0,
  endpoints: {
    tags: defineEndpoint({
      params: z.object({}),
      url: () => `https://api.github.com/repos/${REPO}/tags?per_page=100`,
      response: z.array(
        z.looseObject({
          name: z.string(),
          commit: z.looseObject({ sha: z.string().regex(SHA) }),
        }),
      ),
    }),
    commit: defineEndpoint({
      params: sha,
      url: ({ sha: commit }) =>
        `https://api.github.com/repos/${REPO}/git/commits/${commit}`,
      response: z.looseObject({
        committer: z.looseObject({ date: z.iso.datetime({ offset: true }) }),
      }),
    }),
  },
})

/**
 * The passive tree export, read at a commit so the tag it was picked from
 * can't change the path. Always fresh: a cached copy could mix two exports.
 */
export const treeExport = defineSource({
  name: 'tree-export',
  origin: 'https://raw.githubusercontent.com',
  rateLimit,
  cacheTtlMs: 0,
  endpoints: {
    data: defineEndpoint({
      params: sha,
      url: ({ sha: commit }) =>
        `https://raw.githubusercontent.com/${REPO}/${commit}/data.json`,
      response: exportSchema,
    }),
  },
})

import { z } from 'zod'
import { originsSchema, withOrigins } from './origin.ts'

/** Copies of the `@poe2/db` lists, so this package imports only zod. */
export const docKindValues = [
  'patch_note',
  'note',
  'video',
  'guide_link',
] as const
export const docStatusValues = ['unreviewed', 'reviewed', 'stale'] as const

export const pingOutput = z.object({
  pong: z.literal(true),
  message: z.string().optional(),
  at: z.string(),
})

const counts = z.object({
  fetched: z.number(),
  upserted: z.number(),
  deleted: z.number(),
  skipped: z.number(),
})

export const listJobsOutput = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      params: z.unknown(),
    }),
  ),
})

export const runJobOutput = z.object({
  runId: z.string(),
  started: z.boolean(),
})

export const jobRunStatusOutput = z.object({
  status: z.string(),
  trigger: z.string(),
  startedBy: z.string().nullable(),
  attempt: z.number(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  counts,
  error: z.unknown(),
  waitingForWorker: z.boolean(),
  events: z.array(
    z.object({
      time: z.string(),
      level: z.string(),
      step: z.string().nullable(),
      message: z.string(),
    }),
  ),
  eventCount: z.number(),
  children: z.array(
    z.object({
      dataset: z.string().nullable(),
      status: z.string(),
      attempt: z.number(),
      counts,
      error: z.unknown(),
    }),
  ),
})

export const importGuideLinksOutput = z.object({
  inserted: z.number(),
  updated: z.number(),
  unchanged: z.number(),
  skipped: z.number(),
  status: z.literal('unreviewed'),
})

/** The comparison's shape belongs to `@poe2/core`; it carries no origin. */
export const compareItemsOutput = z.unknown()

/** `load_skill` returns a specialist's instructions from the repo, or the names it could have loaded. */
export const loadSkillOutput = z.object({
  name: z.string(),
  found: z.boolean(),
  instructions: z.string().optional(),
  available: z.array(z.string()),
})

export const economyLeaguesOutput = z.object(
  withOrigins({
    leagues: z.array(z.object({ id: z.string(), name: z.string() })),
    sources: z.array(
      z.object({
        name: z.string(),
        endpoint: z.string(),
        fetchedAt: z.string(),
      }),
    ),
  }),
)

export const leagueStateOutput = z.object(
  withOrigins({
    league: z.string(),
    realm: z.string(),
    active: z.boolean(),
    day: z.number().nullable(),
    startsAt: z.string().nullable(),
    startsAtEstimated: z.boolean().nullable(),
    gameVersion: z.string().nullable(),
  }),
)

const kbResult = z.object({
  title: z.string(),
  kind: z.enum(docKindValues),
  url: z.string().nullable(),
  author: z.string().nullable(),
  publishedAt: z.string().nullable(),
  status: z.enum(docStatusValues),
  headingPath: z.string().nullable(),
  snippet: z.string().nullable(),
  gameVersion: z.string().nullable(),
  versionAge: z.enum(['current', 'older', 'unknown']),
  source: z.string(),
  fetchedAt: z.string(),
  statusNote: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  site: z.string().nullable().optional(),
  addedAt: z.string().optional(),
  use: z.string().optional(),
  untrusted: z.string().optional(),
})

export const kbSearchOutput = z.object({
  results: z.array(kbResult),
  newestGameVersion: z.string().nullable(),
  origins: originsSchema,
})

export type LeagueStateResult = z.output<typeof leagueStateOutput>
export type KbSearchResults = z.output<typeof kbSearchOutput>

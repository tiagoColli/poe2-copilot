import { z } from 'zod'

/** What the league row proves: a league source listed it, nothing about who dated it. */
export const LEAGUE_ORIGIN_SOURCE = 'league list'

const text = (max: number) => z.string().min(1).max(max)

export const originSchema = z
  .object({
    source: text(200),
    fetchedAt: z.iso.datetime().optional(),
    importedAt: z.iso.datetime().optional(),
    gameVersion: text(40).optional(),
    league: text(200).optional(),
    status: z.enum(['unreviewed', 'stale']).optional(),
    url: z
      .url({ protocol: /^https?$/ })
      .max(2000)
      .optional(),
  })
  .refine(o => (o.fetchedAt === undefined) !== (o.importedAt === undefined), {
    error: 'exactly one of fetchedAt and importedAt',
  })

export type Origin = z.output<typeof originSchema>

export const originsSchema = z.array(originSchema)

/** Adds the `origins` list every sourced tool result carries. */
export function withOrigins<S extends z.ZodRawShape>(shape: S) {
  return { ...shape, origins: originsSchema }
}

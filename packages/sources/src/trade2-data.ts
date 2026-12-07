import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const ORIGIN = 'https://www.pathofexile.com'

export const trade2DataDatasets = [
  'stats',
  'items',
  'static',
  'filters',
] as const

export type Trade2DataDataset = (typeof trade2DataDatasets)[number]

const nonEmpty = z.string().min(1)

/** Every body is `{ result: Group[] }` and at least one group must list an entry. */
function groupedBody<G extends z.ZodType>(
  group: G,
  entriesOf: (group: z.output<G>) => readonly unknown[],
) {
  return z
    .looseObject({ result: z.array(group).min(1) })
    .refine(body => body.result.some(g => entriesOf(g).length > 0), {
      error: 'no entries',
    })
}

function labelledGroup<E extends z.ZodType>(entry: E) {
  return z.looseObject({
    id: nonEmpty,
    label: z.string().nullish(),
    entries: z.array(entry),
  })
}

function dataset<R extends z.ZodType>(name: Trade2DataDataset, response: R) {
  return defineEndpoint({
    params: z.object({}),
    url: () => `${ORIGIN}/api/trade2/data/${name}`,
    response,
  })
}

/**
 * The static data the trade site ships for PoE2: stat ids, item bases,
 * currency and search filters. Read fresh, and not local only: the shared
 * database is filled from any process that reaches the trade site.
 */
export const trade2Data = defineSource({
  name: 'trade2-data',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 5, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    stats: dataset(
      'stats',
      groupedBody(
        labelledGroup(
          z.looseObject({ id: nonEmpty, text: nonEmpty, type: z.string() }),
        ),
        g => g.entries,
      ),
    ),
    items: dataset(
      'items',
      groupedBody(
        labelledGroup(
          z.looseObject({
            type: nonEmpty,
            text: z.string().optional(),
            name: z.string().optional(),
            disc: z.string().optional(),
            flags: z.looseObject({}).optional(),
          }),
        ),
        g => g.entries,
      ),
    ),
    static: dataset(
      'static',
      groupedBody(
        labelledGroup(
          z.looseObject({
            id: nonEmpty,
            text: z.string(),
            image: z.string().optional(),
          }),
        ),
        g => g.entries,
      ),
    ),
    filters: dataset(
      'filters',
      groupedBody(
        z.looseObject({
          id: nonEmpty,
          title: z.string().optional(),
          hidden: z.boolean().optional(),
          filters: z.array(
            z.looseObject({ id: nonEmpty, text: z.string().optional() }),
          ),
        }),
        g => g.filters,
      ),
    ),
  },
})

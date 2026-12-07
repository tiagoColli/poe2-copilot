import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

export const EXCHANGE_TYPES = [
  'Currency',
  'Fragments',
  'Abyss',
  'UncutGems',
  'LineageSupportGems',
  'Essences',
  'SoulCores',
  'Idols',
  'Runes',
  'Ritual',
  'Expedition',
  'Delirium',
  'Breach',
  'Verisium',
] as const

export const UNIQUE_TYPES = [
  'UniqueWeapons',
  'UniqueArmours',
  'UniqueAccessories',
  'UniqueFlasks',
  'UniqueCharms',
  'UniqueJewels',
  'UniqueSanctumRelics',
  'UniqueTablets',
  'PrecursorTablets',
] as const

export type ExchangeType = (typeof EXCHANGE_TYPES)[number]
export type UniqueType = (typeof UNIQUE_TYPES)[number]

export type OverviewCore = {
  primary: string
  secondary?: string
  rates: Record<string, number>
}

export type Sparkline = { totalChange: number; data: (number | null)[] }

export type ExchangeLine = {
  id: string
  name: string
  category: string
  detailsId?: string
  primaryValue: number
  volumePrimaryValue: number
  maxVolumeCurrency: string
  maxVolumeRate: number
  sparkline: Sparkline
}

export type ExchangeOverview = {
  core: OverviewCore | null
  lines: ExchangeLine[]
}

export type UniqueLine = {
  id: number
  name: string
  baseType?: string
  variant?: string
  category?: string
  primaryValue: number
  listingCount: number
  sparkline: Sparkline
}

export type UniqueOverview = { core: OverviewCore | null; lines: UniqueLine[] }

const rawCore = z
  .object({
    primary: z.string().optional(),
    secondary: z.string().optional(),
    rates: z.record(z.string(), z.number()).optional(),
    items: z.array(z.unknown()).optional(),
  })
  .optional()

const rawSparkline = z.object({
  totalChange: z.number(),
  data: z.array(z.number().nullable()),
})

type Issue = { message: string; path: (string | number)[] }

function overviewCore(
  core: z.output<typeof rawCore>,
  issues: Issue[],
): OverviewCore | null {
  if (core?.rates === undefined || Object.keys(core.rates).length === 0) {
    return null
  }
  if (core.primary === undefined) {
    issues.push({
      message: 'rates without a primary currency',
      path: ['core', 'primary'],
    })
    return null
  }
  return {
    primary: core.primary,
    ...(core.secondary === undefined ? {} : { secondary: core.secondary }),
    rates: core.rates,
  }
}

function reject(ctx: z.RefinementCtx, issues: Issue[]): never {
  for (const issue of issues) ctx.addIssue({ code: 'custom', ...issue })
  return z.NEVER
}

export const exchangeOverviewResponse = z
  .object({
    core: rawCore,
    lines: z.array(
      z.object({
        id: z.string().min(1),
        primaryValue: z.number(),
        volumePrimaryValue: z.number(),
        maxVolumeCurrency: z.string(),
        maxVolumeRate: z.number(),
        sparkline: rawSparkline,
      }),
    ),
    items: z.array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        category: z.string(),
        detailsId: z.string().optional(),
      }),
    ),
  })
  .transform((raw, ctx): ExchangeOverview => {
    const issues: Issue[] = []
    const core = overviewCore(raw.core, issues)
    const items = new Map<string, (typeof raw.items)[number]>()
    for (const item of raw.items) {
      if (!items.has(item.id)) items.set(item.id, item)
    }
    const lines: ExchangeLine[] = []
    raw.lines.forEach((line, at) => {
      const item = items.get(line.id)
      if (item === undefined) {
        issues.push({
          message: 'no item with this id',
          path: ['lines', at, 'id'],
        })
        return
      }
      lines.push({
        id: line.id,
        name: item.name,
        category: item.category,
        ...(item.detailsId === undefined ? {} : { detailsId: item.detailsId }),
        primaryValue: line.primaryValue,
        volumePrimaryValue: line.volumePrimaryValue,
        maxVolumeCurrency: line.maxVolumeCurrency,
        maxVolumeRate: line.maxVolumeRate,
        sparkline: line.sparkline,
      })
    })
    return issues.length === 0 ? { core, lines } : reject(ctx, issues)
  })

const absentWhenNull = z
  .string()
  .nullish()
  .transform(value => value ?? undefined)

export const uniqueOverviewResponse = z
  .object({
    core: rawCore,
    lines: z.array(
      z.object({
        id: z.int(),
        name: z.string().min(1),
        baseType: absentWhenNull,
        variant: absentWhenNull,
        category: z.string().optional(),
        primaryValue: z.number(),
        listingCount: z.int(),
        sparkLine: rawSparkline,
      }),
    ),
  })
  .transform((raw, ctx): UniqueOverview => {
    const issues: Issue[] = []
    const core = overviewCore(raw.core, issues)
    const lines = raw.lines.map((line): UniqueLine => ({
      id: line.id,
      name: line.name,
      ...(line.baseType === undefined ? {} : { baseType: line.baseType }),
      ...(line.variant === undefined ? {} : { variant: line.variant }),
      ...(line.category === undefined ? {} : { category: line.category }),
      primaryValue: line.primaryValue,
      listingCount: line.listingCount,
      sparkline: line.sparkLine,
    }))
    return issues.length === 0 ? { core, lines } : reject(ctx, issues)
  })

const ORIGIN = 'https://poe.ninja'
const ECONOMY = `${ORIGIN}/poe2/api/economy`

const query = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')

export const poeNinja = defineSource({
  name: 'poe-ninja',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 300_000,
  endpoints: {
    leagues: defineEndpoint({
      params: z.object({}),
      url: () => `${ECONOMY}/leagues`,
      response: z
        .array(z.object({ id: z.string().min(1), name: z.string().min(1) }))
        .min(1),
    }),
    'exchange-overview': defineEndpoint({
      params: z.object({
        league: z.string().min(1),
        type: z.enum(EXCHANGE_TYPES),
      }),
      url: ({ league, type }) =>
        `${ECONOMY}/exchange/current/overview?${query({ league, type })}`,
      response: exchangeOverviewResponse,
    }),
    'unique-overview': defineEndpoint({
      params: z.object({
        league: z.string().min(1),
        type: z.enum(UNIQUE_TYPES),
      }),
      url: ({ league, type }) =>
        `${ECONOMY}/stash/current/item/overview?${query({ league, type })}`,
      response: uniqueOverviewResponse,
    }),
  },
})

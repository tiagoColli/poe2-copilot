import { z } from 'zod'
import { GameVersionLabelError, parseGameVersion } from '../game-version.ts'

export const GUIDE_TYPES = [
  'build',
  'tier list',
  'league start',
  'leveling',
  'beginner',
  'crafting',
  'endgame',
  'economy',
  'mechanics',
] as const

export const RATINGS = ['high', 'medium', 'low'] as const

export const GUIDE_LINK_CAPS = {
  url: 2048,
  title: 200,
  author: 80,
  class: 40,
  ascendancy: 60,
  skill: 80,
  rank: 40,
  note: 280,
  gameVersion: 40,
} as const

export const MAX_GUIDE_LINKS = 500

const MAX_HOSTNAME = 253

const notOneLine = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u

function line(max: number) {
  return z
    .string()
    .refine(
      value => !notOneLine.test(value),
      'must be one line with no control, format or invisible characters',
    )
    .trim()
    .min(1, 'must not be empty; leave the field out instead')
    .max(max)
}

const urlField = line(GUIDE_LINK_CAPS.url).superRefine((value, ctx) => {
  const url = URL.parse(value)
  if (url === null) {
    ctx.addIssue({ code: 'custom', message: 'must be a URL' })
  } else if (url.protocol !== 'https:') {
    ctx.addIssue({ code: 'custom', message: 'must be an https URL' })
  } else if (url.username !== '' || url.password !== '') {
    ctx.addIssue({
      code: 'custom',
      message: 'must not carry a user name or password',
    })
  } else if (url.href.length - url.hash.length > GUIDE_LINK_CAPS.url) {
    ctx.addIssue({
      code: 'custom',
      message: `the URL must be at most ${String(GUIDE_LINK_CAPS.url)} characters once encoded`,
    })
  } else if (url.hostname.length > MAX_HOSTNAME) {
    ctx.addIssue({
      code: 'custom',
      message: `the host must be at most ${String(MAX_HOSTNAME)} characters`,
    })
  }
})

const gameVersionField = line(GUIDE_LINK_CAPS.gameVersion).transform(
  (label, ctx) => {
    try {
      return parseGameVersion(label).version
    } catch (error) {
      if (!(error instanceof GameVersionLabelError)) throw error
      ctx.addIssue({ code: 'custom', message: error.message })
      return z.NEVER
    }
  },
)

export const guideLinkSchema = z.strictObject({
  url: urlField,
  title: line(GUIDE_LINK_CAPS.title),
  guideType: z.enum(GUIDE_TYPES),
  author: line(GUIDE_LINK_CAPS.author).optional(),
  class: line(GUIDE_LINK_CAPS.class).optional(),
  ascendancy: line(GUIDE_LINK_CAPS.ascendancy).optional(),
  skill: line(GUIDE_LINK_CAPS.skill).optional(),
  gameVersion: gameVersionField.optional(),
  rank: line(GUIDE_LINK_CAPS.rank).optional(),
  relevance: z.enum(RATINGS).optional(),
  risk: z.enum(RATINGS).optional(),
  note: line(GUIDE_LINK_CAPS.note).optional(),
})

/** A guide-link list of 1 to `max` links, no two the same link. */
export function guideLinkListSchemaOf(max: number) {
  return z
    .strictObject({
      links: z.array(guideLinkSchema).min(1, 'the list is empty').max(max),
    })
    .superRefine(({ links }, ctx) => {
      const firstIndex = new Map<string, number>()
      links.forEach((link, index) => {
        if (URL.parse(link.url) === null) return
        const key = guideLinkKey(link.url)
        const first = firstIndex.get(key)
        if (first === undefined) {
          firstIndex.set(key, index)
          return
        }
        ctx.addIssue({
          code: 'custom',
          path: ['links', index],
          message: `links[${String(index)}] is the same link as links[${String(first)}]`,
        })
      })
    })
}

export const guideLinkListSchema = guideLinkListSchemaOf(MAX_GUIDE_LINKS)

export type GuideLink = z.output<typeof guideLinkSchema>
export type GuideLinkList = z.output<typeof guideLinkListSchema>
export type GuideType = (typeof GUIDE_TYPES)[number]
export type Rating = (typeof RATINGS)[number]

export type GuideLinkProblem = { path: PropertyKey[]; message: string }

export type GuideLinkListResult =
  | { ok: true; list: GuideLinkList }
  | { ok: false; problems: GuideLinkProblem[] }

export function parseGuideLinkList(value: unknown): GuideLinkListResult {
  const result = guideLinkListSchema.safeParse(value)
  if (result.success) return { ok: true, list: result.data }
  return {
    ok: false,
    problems: result.error.issues.map(issue => ({
      path: issue.path,
      message: issue.message,
    })),
  }
}

function hostOf(url: URL): string {
  return url.hostname
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^www\./, '')
}

/** The host a guide link is on, without `www.`. */
export function guideLinkSite(url: string): string {
  return hostOf(new URL(url))
}

/**
 * The key that makes two guide links the same link: host without `www.`,
 * port when not the default, path without a trailing `/`, and query. The
 * fragment is dropped.
 */
export function guideLinkKey(url: string): string {
  const parsed = new URL(url)
  const port = parsed.port === '' ? '' : `:${parsed.port}`
  const path =
    parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '')
  return `https://${hostOf(parsed)}${port}${path === '' ? '/' : path}${parsed.search}`
}

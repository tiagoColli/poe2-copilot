import { z } from 'zod'
import { defineEndpoint, defineSource } from './define.ts'

const ORIGIN = 'https://gggtracker.com'

export const forumPostSchema = z.object({
  id: z.int(),
  thread_id: z.int(),
  thread_title: z.string(),
  forum_id: z.int(),
  forum_name: z.string(),
  poster: z.string(),
  time: z.iso.datetime({ offset: true }),
  body_html: z.string(),
  host: z.string(),
})

export type ForumPost = z.output<typeof forumPostSchema>

export type ForumPostItem = { type: 'forum_post'; data: ForumPost }
export type OtherActivityItem = { type: string; data: unknown }
export type ActivityItem = ForumPostItem | OtherActivityItem

const activityItem = z
  .object({ type: z.string(), data: z.unknown() })
  .transform((item, ctx): ActivityItem => {
    if (item.type !== 'forum_post') return item
    const parsed = forumPostSchema.safeParse(item.data)
    if (parsed.success) return { type: 'forum_post', data: parsed.data }
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: 'custom',
        message: issue.message,
        path: ['data', ...issue.path],
      })
    }
    return z.NEVER
  })

export function isForumPostItem(item: ActivityItem): item is ForumPostItem {
  return item.type === 'forum_post'
}

export const gggtracker = defineSource({
  name: 'gggtracker',
  origin: ORIGIN,
  rateLimit: { rules: [{ hits: 1, periodS: 2, restrictS: 0 }] },
  cacheTtlMs: 0,
  endpoints: {
    activity: defineEndpoint({
      params: z.object({
        next: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,200}$/)
          .optional(),
      }),
      url: ({ next }) =>
        next === undefined
          ? `${ORIGIN}/activity.json`
          : `${ORIGIN}/activity.json?next=${encodeURIComponent(next)}`,
      response: z.object({
        activity: z.array(activityItem),
        next: z.string().nullish(),
      }),
    }),
  },
})

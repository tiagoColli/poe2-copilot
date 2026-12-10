import { z } from 'zod'
import { pathMessageSchema } from './chat.ts'
import { reportCopySchema } from './report.ts'

const iso = z.iso.datetime()

/** One conversation in the admin list, across users. */
export const adminConversationItemSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string().nullable(),
  userName: z.string().nullable(),
  title: z.string().nullable(),
  updatedAt: iso,
  archived: z.boolean(),
  /** What its model calls cost; a call with no cost yet counts as 0 here and in `pendingCosts`. */
  cost: z.number(),
  pendingCosts: z.number().int(),
})

export type AdminConversationItem = z.infer<typeof adminConversationItemSchema>

export const adminConversationPageSchema = z.object({
  items: z.array(adminConversationItemSchema),
  /** Opaque; pass it back as `cursor` for the next page. */
  next: z.string().nullable(),
})

export type AdminConversationPage = z.infer<typeof adminConversationPageSchema>

export const adminModelCallSchema = z.object({
  id: z.string(),
  messageId: z.string().nullable(),
  purpose: z.string(),
  model: z.string(),
  provider: z.string().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cachedTokens: z.number().nullable(),
  cost: z.number().nullable(),
  ended: z.string().nullable(),
  createdAt: iso,
})

export type AdminModelCall = z.infer<typeof adminModelCallSchema>

export const adminToolCallSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  toolCallId: z.string(),
  name: z.string(),
  arguments: z.unknown(),
  result: z.unknown(),
  status: z.string(),
  durationMs: z.number().nullable(),
  origins: z.array(z.unknown()),
  createdAt: iso,
})

export type AdminToolCall = z.infer<typeof adminToolCallSchema>

/** A conversation with every step: its current path, model calls and tool calls in stored order. */
export const adminConversationDetailSchema = z.object({
  conversation: z.object({
    id: z.uuid(),
    userId: z.uuid(),
    userEmail: z.string().nullable(),
    userName: z.string().nullable(),
    title: z.string().nullable(),
    archived: z.boolean(),
    createdAt: iso,
    updatedAt: iso,
  }),
  /** The summary an archived conversation keeps. */
  summary: z.string().nullable(),
  path: z.array(pathMessageSchema),
  problems: z.array(z.object({ messageId: z.string(), reason: z.string() })),
  /** Messages stored outside the current path (edited or regenerated versions). */
  otherVersions: z.number().int(),
  modelCalls: z.array(adminModelCallSchema),
  toolCalls: z.array(adminToolCallSchema),
  cost: z.object({ total: z.number(), pending: z.number().int() }),
})

export type AdminConversationDetail = z.infer<
  typeof adminConversationDetailSchema
>

export const adminReportItemSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string().nullable(),
  conversationId: z.uuid(),
  messageId: z.uuid(),
  createdAt: iso,
  comment: z.string().nullable(),
  evalCaseId: z.string().nullable(),
  /** The stored copy no longer parses: the detail does not send it. */
  damaged: z.boolean(),
})

export type AdminReportItem = z.infer<typeof adminReportItemSchema>

export const adminReportPageSchema = z.object({
  items: z.array(adminReportItemSchema),
  next: z.string().nullable(),
})

export type AdminReportPage = z.infer<typeof adminReportPageSchema>

export const adminReportDetailSchema = adminReportItemSchema.extend({
  evalMarkedAt: iso.nullable(),
  /** Null when the copy is damaged. */
  copy: reportCopySchema.nullable(),
})

export type AdminReportDetail = z.infer<typeof adminReportDetailSchema>

export const adminUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: z.enum(['admin', 'member']),
  createdAt: iso,
})

export type AdminUser = z.infer<typeof adminUserSchema>

export const adminUsersSchema = z.array(adminUserSchema)

/** The body of `POST /api/admin/users/:id/delete`: the user's email, typed again. */
export const deleteUserBodySchema = z.strictObject({
  confirmEmail: z.string().min(1).max(320),
})

export const adminInviteSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  invitedByUserId: z.string().nullable(),
  createdAt: iso,
})

export type AdminInvite = z.infer<typeof adminInviteSchema>

const spendSchema = z.object({ spentToday: z.number(), spentMonth: z.number() })

/** `GET /api/admin/usage`: spend per person and in total, the caps and when they reset. */
export const adminUsageSchema = z.object({
  dailyCap: z.number().nullable(),
  monthlyCap: z.number().nullable(),
  dayResetsAt: iso,
  monthResetsAt: iso,
  users: z.array(spendSchema.extend({ userId: z.string() })),
  /** Calls with no user: background jobs and deleted users. */
  unattributed: spendSchema,
  total: spendSchema,
})

export type AdminUsage = z.infer<typeof adminUsageSchema>

import {
  adminConversationDetailSchema,
  adminConversationPageSchema,
  adminInviteSchema,
  adminReportDetailSchema,
  adminReportPageSchema,
  adminUsageSchema,
  adminUsersSchema,
  type AdminConversationDetail,
  type AdminConversationPage,
  type AdminInvite,
  type AdminReportDetail,
  type AdminReportPage,
  type AdminUsage,
  type AdminUser,
} from '@poe2/shapes'
import { z } from 'zod'
import { ApiFailure, SignedOut } from './conversations'

export const adminKeys = {
  conversations: ['admin', 'conversations'] as const,
  conversation: (id: string) => ['admin', 'conversation', id] as const,
  reports: ['admin', 'reports'] as const,
  report: (id: string) => ['admin', 'report', id] as const,
  usage: ['admin', 'usage'] as const,
  users: ['admin', 'users'] as const,
  invites: ['admin', 'invites'] as const,
  role: ['session', 'role'] as const,
}

async function call(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<Response> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    ...(body !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (response.status === 401) throw new SignedOut()
  if (!response.ok) {
    const error = z
      .object({ error: z.string() })
      .safeParse(await response.json().catch(() => null))
    throw new ApiFailure(
      response.status,
      error.success ? error.data.error : undefined,
    )
  }
  return response
}

async function read<T>(
  response: Response,
  schema: { safeParse: (input: unknown) => { success: boolean; data?: T } },
): Promise<T> {
  const result = schema.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new ApiFailure(response.status, 'bad_response')
  return result.data as T
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

export async function listAdminConversations(input: {
  cursor?: string | undefined
  userId?: string | undefined
}): Promise<AdminConversationPage> {
  return read(
    await call(`/api/admin/conversations${query(input)}`),
    adminConversationPageSchema,
  )
}

export async function readAdminConversation(
  id: string,
): Promise<AdminConversationDetail> {
  return read(
    await call(`/api/admin/conversations/${id}`),
    adminConversationDetailSchema,
  )
}

export async function listAdminReports(input: {
  cursor?: string | undefined
}): Promise<AdminReportPage> {
  return read(
    await call(`/api/admin/reports${query(input)}`),
    adminReportPageSchema,
  )
}

export async function readAdminReport(id: string): Promise<AdminReportDetail> {
  return read(await call(`/api/admin/reports/${id}`), adminReportDetailSchema)
}

export async function readAdminUsage(): Promise<AdminUsage> {
  return read(await call('/api/admin/usage'), adminUsageSchema)
}

export async function listAdminUsers(): Promise<AdminUser[]> {
  return read(await call('/api/admin/users'), adminUsersSchema)
}

export async function listAdminInvites(): Promise<AdminInvite[]> {
  return read(await call('/api/admin/invites'), adminInviteSchema.array())
}

export async function addAdminInvite(email: string): Promise<void> {
  await call('/api/admin/invites', 'POST', { email })
}

export async function removeAdminInvite(id: string): Promise<void> {
  await call(`/api/admin/invites/${id}`, 'DELETE')
}

export async function setAdminRole(
  id: string,
  role: 'admin' | 'member',
): Promise<void> {
  await call(`/api/admin/users/${id}/role`, 'PUT', { role })
}

export async function deleteAdminUser(
  id: string,
  confirmEmail: string,
): Promise<void> {
  await call(`/api/admin/users/${id}/delete`, 'POST', { confirmEmail })
}

const sessionSchema = z
  .object({ user: z.object({ role: z.string().optional() }) })
  .nullable()

/** The signed-in user's role, from the sign-in library's session route; `undefined` when not signed in. */
export async function readSessionRole(): Promise<string | undefined> {
  const response = await call('/api/auth/get-session')
  const session = sessionSchema.safeParse(
    await response.json().catch(() => null),
  )
  return session.success ? session.data?.user.role : undefined
}

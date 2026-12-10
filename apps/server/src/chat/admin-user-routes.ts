import {
  LastAdminDeleteError,
  SelfDeleteError,
  UserNotFoundError,
  type SessionData,
} from '@poe2/db/chat'
import { deleteUserBodySchema, type AdminUser } from '@poe2/shapes'
import { z } from 'zod'
import { readJsonInput, sendJson } from '../http-json.ts'
import { ApiError, type ApiRoute } from './api.ts'
import type { TurnRegistry } from './turn-registry.ts'

type Admin = NonNullable<SessionData['admin']>

export type AdminUserData = {
  admin?: Pick<Admin, 'listUsers' | 'deleteUser' | 'conversationIdsOf'>
}

export type AdminUserRoutesDeps = {
  /** The running turns, so a deleted user's are stopped first. */
  turns: Pick<TurnRegistry, 'running' | 'stop' | 'refuseUser' | 'allowUser'>
}

const idParam = z.uuid()

async function jsonBody(
  req: Parameters<typeof readJsonInput>[0],
): Promise<unknown> {
  const read = await readJsonInput(req)
  if (!('input' in read)) throw new ApiError(read.status, read.error)
  return read.input
}

/** Who has an account, and deleting one after the admin types their email. Admin only. */
export function adminUserRoutes({
  turns,
}: AdminUserRoutesDeps): ApiRoute<AdminUserData>[] {
  return [
    {
      method: 'GET',
      pattern: '/api/admin/users',
      access: 'admin',
      handle: async ({ res, data }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const users = await data.admin.listUsers()
        const body: AdminUser[] = users.map(user => ({
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role === 'admin' ? 'admin' : 'member',
          createdAt: user.createdAt.toISOString(),
        }))
        sendJson(res, 200, body)
      },
    },
    {
      method: 'POST',
      pattern: '/api/admin/users/:id/delete',
      access: 'admin',
      handle: async ({ req, res, data, params, user }) => {
        const { admin } = data
        if (admin === undefined) throw new ApiError(403, 'forbidden')
        const id = idParam.safeParse(params.id)
        if (!id.success) throw new ApiError(404, 'not_found')
        const { confirmEmail } = deleteUserBodySchema.parse(await jsonBody(req))
        const target = (await admin.listUsers()).find(
          candidate => candidate.id === id.data,
        )
        if (target === undefined) throw new ApiError(404, 'not_found')
        if (confirmEmail.trim().toLowerCase() !== target.email.toLowerCase()) {
          throw new ApiError(400, 'confirm_email_mismatch')
        }
        if (target.id === user.id) throw new ApiError(409, 'cannot_delete_self')
        // no new turn may start between stopping the running ones and the delete
        turns.refuseUser(target.id)
        const owned = new Set(await admin.conversationIdsOf(target.id))
        await Promise.all(
          turns
            .running()
            .filter(conversationId => owned.has(conversationId))
            .map(conversationId => turns.stop(conversationId, 'user_deleted')),
        )
        try {
          await admin.deleteUser(target.id)
        } catch (error) {
          turns.allowUser(target.id)
          if (error instanceof UserNotFoundError) {
            throw new ApiError(404, 'not_found')
          }
          if (error instanceof SelfDeleteError) {
            throw new ApiError(409, 'cannot_delete_self')
          }
          if (error instanceof LastAdminDeleteError) {
            throw new ApiError(409, 'last_admin')
          }
          throw error
        }
        res.writeHead(204).end()
      },
    },
  ]
}

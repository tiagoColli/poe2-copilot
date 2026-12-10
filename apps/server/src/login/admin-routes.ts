import {
  addInvite,
  LastAdminError,
  listInvites,
  removeInvite,
  setUserRole,
  USER_ROLES,
  type Db,
} from '@poe2/db'
import { z } from 'zod'
import { ApiError, type ApiRoute } from '../chat/api.ts'
import { readJsonInput, sendJson } from '../http-json.ts'

const emailBody = z.strictObject({ email: z.string().trim().pipe(z.email()) })
const roleBody = z.strictObject({ role: z.enum(USER_ROLES) })
const idParam = z.uuid()

async function jsonBody(
  req: Parameters<typeof readJsonInput>[0],
): Promise<unknown> {
  const read = await readJsonInput(req)
  if (!('input' in read)) throw new ApiError(read.status, read.error)
  return read.input
}

function idOf(params: Record<string, string | undefined>): string {
  const parsed = idParam.safeParse(params.id)
  if (!parsed.success) throw new ApiError(400, 'invalid_request')
  return parsed.data
}

/** The admin-only routes: the invite list and user roles. */
export function adminRoutes(deps: { db: Db }): ApiRoute[] {
  const { db } = deps
  return [
    {
      method: 'POST',
      pattern: '/api/admin/invites',
      access: 'admin',
      handle: async ({ req, res, user }) => {
        const { email } = emailBody.parse(await jsonBody(req))
        const { invite, created } = await addInvite(db, {
          email,
          invitedByUserId: user.id,
        })
        sendJson(res, created ? 201 : 200, invite)
      },
    },
    {
      method: 'GET',
      pattern: '/api/admin/invites',
      access: 'admin',
      handle: async ({ res }) => {
        sendJson(res, 200, await listInvites(db))
      },
    },
    {
      method: 'DELETE',
      pattern: '/api/admin/invites/:id',
      access: 'admin',
      handle: async ({ res, params }) => {
        if (!(await removeInvite(db, idOf(params)))) {
          throw new ApiError(404, 'not_found')
        }
        res.writeHead(204).end()
      },
    },
    {
      method: 'PUT',
      pattern: '/api/admin/users/:id/role',
      access: 'admin',
      handle: async ({ req, res, params, user }) => {
        const id = idOf(params)
        const { role } = roleBody.parse(await jsonBody(req))
        if (id === user.id) throw new ApiError(409, 'cannot_change_own_role')
        try {
          const updated = await setUserRole(db, id, role)
          if (!updated) throw new ApiError(404, 'not_found')
          sendJson(res, 200, {
            id: updated.id,
            email: updated.email,
            role: updated.role,
          })
        } catch (error) {
          if (error instanceof LastAdminError) {
            throw new ApiError(409, 'last_admin')
          }
          throw error
        }
      },
    },
  ]
}

import type { Logger } from '@poe2/core'
import type { Db } from '../client.ts'
import { createAdminData, type AdminData } from './admin.ts'
import { createUserData, type UserData } from './user-data.ts'

export type SessionLike = { id: string; role: string }

export type SessionData = UserData & { admin?: AdminData }

/**
 * The only way a route gets data. Everyone gets the user layer for their own
 * id; an admin session also gets `admin`; nobody gets the system module.
 */
export function dataForSession(
  db: Db,
  session: SessionLike,
  options: { logger?: Logger } = {},
): SessionData {
  const user = createUserData(db, session, options)
  if (session.role !== 'admin') return user
  return { ...user, admin: createAdminData(db, session, options) }
}

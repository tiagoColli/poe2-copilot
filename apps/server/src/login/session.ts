import { USER_ROLES } from '@poe2/db'
import { z } from 'zod'
import type { ApiUser } from '../chat/api.ts'

const sessionUser = z.object({
  id: z.string().min(1),
  role: z.enum(USER_ROLES),
})

/** The user a session stands for, or `undefined` when its role is not known. */
export function toApiUser(user: unknown): ApiUser | undefined {
  const parsed = sessionUser.safeParse(user)
  return parsed.success
    ? { id: parsed.data.id, role: parsed.data.role }
    : undefined
}

import type { SessionData } from '@poe2/db/chat'
import { ApiError, type ApiRoute } from './api.ts'
import type { ChatData } from './chat-data.ts'
import { sendJson } from '../http-json.ts'
import { utcWindows } from './spend.ts'
import type { SpendCaps } from './spend-guard.ts'

const HOUR_MS = 3_600_000

export type UsageData = ChatData & {
  admin?: Pick<NonNullable<SessionData['admin']>, 'spentByUser'>
}

export type UsageRoutesDeps = {
  caps: SpendCaps
  messagesPerHour: number
  now?: () => Date
}

/** `GET /api/usage` for the signed-in user; `GET /api/admin/usage` for everyone. */
export function usageRoutes({
  caps,
  messagesPerHour,
  now = () => new Date(),
}: UsageRoutesDeps): ApiRoute<UsageData>[] {
  return [
    {
      method: 'GET',
      pattern: '/api/usage',
      access: 'session',
      handle: async ({ res, data }) => {
        const at = now()
        const windows = utcWindows(at)
        const [spentToday, spentMonth, window] = await Promise.all([
          data.modelCalls.spentSince(windows.dayStart),
          data.modelCalls.spentSince(windows.monthStart),
          data.messages.countUserMessagesSince(
            new Date(at.getTime() - HOUR_MS),
          ),
        ])
        sendJson(res, 200, {
          spentToday,
          spentMonth,
          dailyCap: caps.dailyCap,
          monthlyCap: caps.monthlyCap,
          dayResetsAt: windows.dayReset.toISOString(),
          monthResetsAt: windows.monthReset.toISOString(),
          messagesLastHour: window.count,
          messagesPerHour,
        })
      },
    },
    {
      method: 'GET',
      pattern: '/api/admin/usage',
      access: 'admin',
      handle: async ({ res, data }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const windows = utcWindows(now())
        const [today, month] = await Promise.all([
          data.admin.spentByUser(windows.dayStart),
          data.admin.spentByUser(windows.monthStart),
        ])
        const rows = new Map<
          string | null,
          { spentToday: number; spentMonth: number }
        >()
        for (const row of month) {
          rows.set(row.userId, { spentToday: 0, spentMonth: row.spent })
        }
        for (const row of today) {
          const entry = rows.get(row.userId) ?? { spentToday: 0, spentMonth: 0 }
          rows.set(row.userId, { ...entry, spentToday: row.spent })
        }
        const users = [...rows]
          .flatMap(([userId, spent]) =>
            userId === null ? [] : [{ userId, ...spent }],
          )
          .sort((a, b) => a.userId.localeCompare(b.userId))
        const unattributed = rows.get(null) ?? { spentToday: 0, spentMonth: 0 }
        const all = [...users, unattributed]
        sendJson(res, 200, {
          dailyCap: caps.dailyCap,
          monthlyCap: caps.monthlyCap,
          dayResetsAt: windows.dayReset.toISOString(),
          monthResetsAt: windows.monthReset.toISOString(),
          users,
          unattributed,
          total: {
            spentToday: all.reduce((sum, row) => sum + row.spentToday, 0),
            spentMonth: all.reduce((sum, row) => sum + row.spentMonth, 0),
          },
        })
      },
    },
  ]
}

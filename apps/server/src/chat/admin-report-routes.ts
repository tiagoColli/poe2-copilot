import type { AdminReportListRow, SessionData } from '@poe2/db/chat'
import type { AdminReportDetail, AdminReportPage } from '@poe2/shapes'
import { z } from 'zod'
import { sendJson } from '../http-json.ts'
import { encodeCursor, pageParams } from './admin-cursor.ts'
import { ApiError, type ApiRoute } from './api.ts'

type Admin = NonNullable<SessionData['admin']>

export type AdminReportData = {
  admin?: Pick<Admin, 'pageReports' | 'readReport'>
}

const idParam = z.uuid()

function toItem(row: AdminReportListRow) {
  return {
    id: row.id,
    userId: row.userId,
    userEmail: row.userEmail,
    conversationId: row.conversationId,
    messageId: row.messageId,
    createdAt: row.createdAt.toISOString(),
    comment: row.comment,
    evalCaseId: row.evalCaseId,
    damaged: row.damaged,
  }
}

/** The reports users sent, newest first, and one report from its stored copy. Admin only. */
export function adminReportRoutes(): ApiRoute<AdminReportData>[] {
  return [
    {
      method: 'GET',
      pattern: '/api/admin/reports',
      access: 'admin',
      handle: async ({ res, data, url }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const { limit, after } = pageParams(url)
        const page = await data.admin.pageReports({
          ...(limit !== undefined && { limit }),
          ...(after !== undefined && { after }),
        })
        const body: AdminReportPage = {
          items: page.items.map(toItem),
          next: page.next === null ? null : encodeCursor(page.next),
        }
        sendJson(res, 200, body)
      },
    },
    {
      method: 'GET',
      pattern: '/api/admin/reports/:id',
      access: 'admin',
      handle: async ({ res, data, params }) => {
        if (data.admin === undefined) throw new ApiError(403, 'forbidden')
        const id = idParam.safeParse(params.id)
        if (!id.success) throw new ApiError(404, 'not_found')
        const row = await data.admin.readReport(id.data)
        if (row === undefined) throw new ApiError(404, 'not_found')
        const body: AdminReportDetail = {
          ...toItem(row),
          evalMarkedAt: row.evalMarkedAt?.toISOString() ?? null,
          copy: row.copy,
        }
        sendJson(res, 200, body)
      },
    },
  ]
}

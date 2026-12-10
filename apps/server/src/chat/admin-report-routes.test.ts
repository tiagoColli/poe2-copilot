import { afterEach, describe, expect, test } from 'vitest'
import { adminReportDetailSchema, adminReportPageSchema } from '@poe2/shapes'
import type { AdminReportRow } from '@poe2/db/chat'
import type { ApiUser } from './api.ts'
import {
  adminReportRoutes,
  type AdminReportData,
} from './admin-report-routes.ts'
import { asUser, startTestChat, type TestChat } from './test-server.ts'

const ADMIN: ApiUser = { id: 'admin-1', role: 'admin' }
const ID = '0195f8a0-0000-7000-8000-0000000000e1'
const CONV = '0195f8a0-0000-7000-8000-0000000000c1'
const MSG = '0195f8a0-0000-7000-8000-0000000000a1'
const USER = '0195f8a0-0000-7000-8000-0000000000b1'

const copy = {
  version: 1,
  answer: {
    id: MSG,
    role: 'assistant',
    status: 'complete',
    model: 'x/m',
    createdAt: '2026-12-09T10:00:00.000Z',
    parts: [{ type: 'text', text: 'about 200 chaos' }],
    partsValid: true,
  },
  path: [],
  pathProblems: [],
  sessionBlock: 'League: Dawn',
  loadedSkills: ['trade'],
  toolCalls: [],
} as const

const row = (extra: Partial<AdminReportRow> = {}): AdminReportRow => ({
  id: ID,
  userId: USER,
  userEmail: 'a@example.com',
  conversationId: CONV,
  messageId: MSG,
  createdAt: new Date('2026-12-09T11:00:00Z'),
  comment: 'wrong price',
  evalCaseId: null,
  evalMarkedAt: null,
  damaged: false,
  copy: copy as never,
  ...extra,
})

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function server(rows: AdminReportRow[]) {
  chat = await startTestChat<AdminReportData>({
    routes: adminReportRoutes(),
    context: () => ({
      admin: {
        pageReports: () => Promise.resolve({ items: rows, next: null }),
        readReport: id => Promise.resolve(rows.find(r => r.id === id)),
      },
    }),
  })
  return async (path: string, user: ApiUser | null = ADMIN) => {
    const response = await fetch(`${chat?.url ?? ''}${path}`, {
      headers: user === null ? {} : asUser(user),
    })
    return {
      status: response.status,
      text: await response.text(),
    }
  }
}

describe('admin report routes', () => {
  test('lists reports and opens one from its stored copy', async () => {
    const get = await server([row()])
    const list = await get('/api/admin/reports')
    expect(
      adminReportPageSchema.parse(JSON.parse(list.text)).items,
    ).toHaveLength(1)
    const one = await get(`/api/admin/reports/${ID}`)
    expect(one.status).toBe(200)
    const detail = adminReportDetailSchema.parse(JSON.parse(one.text))
    expect(detail.copy?.sessionBlock).toBe('League: Dawn')
    expect(detail.copy?.loadedSkills).toEqual(['trade'])
    expect(detail.comment).toBe('wrong price')
  })

  test('a report whose conversation was deleted still opens: the copy stands alone', async () => {
    const get = await server([
      row({ conversationId: '0195f8a0-0000-7000-8000-0000000000dd' }),
    ])
    expect((await get(`/api/admin/reports/${ID}`)).status).toBe(200)
  })

  test('a damaged copy is listed as damaged and its detail does not send the raw data', async () => {
    const get = await server([row({ damaged: true, copy: null })])
    const list = adminReportPageSchema.parse(
      JSON.parse((await get('/api/admin/reports')).text),
    )
    expect(list.items[0]?.damaged).toBe(true)
    const one = await get(`/api/admin/reports/${ID}`)
    const detail = adminReportDetailSchema.parse(JSON.parse(one.text))
    expect(detail.damaged).toBe(true)
    expect(detail.copy).toBeNull()
    expect(one.text).not.toContain('snapshot')
  })

  test('an unknown or malformed id is 404 and a member 403', async () => {
    const get = await server([row()])
    expect(
      (await get('/api/admin/reports/0195f8a0-0000-7000-8000-0000000000ff'))
        .status,
    ).toBe(404)
    expect((await get('/api/admin/reports/nope')).status).toBe(404)
    expect(
      (await get('/api/admin/reports', { id: 'm', role: 'member' })).status,
    ).toBe(403)
    expect((await get('/api/admin/reports?limit=0')).status).toBe(400)
  })
})

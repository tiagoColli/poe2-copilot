import { eq, sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { messageReports } from '../schema/index.ts'
import { createAdminData } from './admin.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

async function reported() {
  const db = getDb()
  const user = await addUser(db)
  const data = createUserData(db, user)
  const conversation = await data.conversations.create()
  const q = await data.messages.append({
    conversationId: conversation.id,
    role: 'user',
    parts: text('q'),
  })
  const a = await data.messages.append({
    conversationId: conversation.id,
    parentId: q?.message.id ?? '',
    role: 'assistant',
    parts: text('a'),
  })
  const made = await data.reports.create({
    messageId: a?.message.id ?? '',
    conversationId: conversation.id,
    comment: 'bad',
  })
  return { db, user, data, conversation, report: made?.report }
}

describe('admin reports', () => {
  test('lists reports newest first and opens each from its stored copy', async () => {
    const db = getDb()
    const admin = createAdminData(db, await addUser(db, 'admin'))
    const one = await reported()
    const two = await reported()
    await db
      .update(messageReports)
      .set({ createdAt: new Date('2032-01-01T00:00:00Z') })
      .where(eq(messageReports.id, one.report?.id ?? ''))
    await db
      .update(messageReports)
      .set({ createdAt: new Date('2032-01-02T00:00:00Z') })
      .where(eq(messageReports.id, two.report?.id ?? ''))
    const page = await admin.pageReports({ limit: 100 })
    const ids = page.items.map(i => i.id)
    expect(ids.indexOf(two.report?.id ?? '')).toBeLessThan(
      ids.indexOf(one.report?.id ?? ''),
    )
    const opened = await admin.readReport(one.report?.id ?? '')
    expect(opened?.copy?.answer.id).toBe(one.report?.messageId)
    expect(opened?.comment).toBe('bad')
    expect(opened?.userEmail).toContain('@')
  })

  test('three reports with the same time page by id with none repeated', async () => {
    const db = getDb()
    const admin = createAdminData(db, await addUser(db, 'admin'))
    const made = [await reported(), await reported(), await reported()]
    const tied = sql`'2033-03-03 03:03:03.654321+00'::timestamptz`
    for (const r of made) {
      await db
        .update(messageReports)
        .set({ createdAt: tied })
        .where(eq(messageReports.id, r.report?.id ?? ''))
    }
    const page1 = await admin.pageReports({ limit: 2 })
    const page2 = await admin.pageReports({
      limit: 2,
      ...(page1.next && { after: page1.next }),
    })
    const seen = [...page1.items, ...page2.items]
      .map(i => i.id)
      .filter(id => made.some(m => m.report?.id === id))
    expect(new Set(seen).size).toBe(3)
  })

  test('a report whose conversation was deleted still opens', async () => {
    const db = getDb()
    const admin = createAdminData(db, await addUser(db, 'admin'))
    const r = await reported()
    await r.data.conversations.delete(r.conversation.id)
    expect((await admin.readReport(r.report?.id ?? ''))?.copy).not.toBeNull()
  })

  test('a damaged copy is listed as damaged and carries no copy', async () => {
    const db = getDb()
    const admin = createAdminData(db, await addUser(db, 'admin'))
    const r = await reported()
    await db
      .update(messageReports)
      .set({ snapshot: { version: 2 } })
      .where(eq(messageReports.id, r.report?.id ?? ''))
    const opened = await admin.readReport(r.report?.id ?? '')
    expect(opened).toMatchObject({ damaged: true, copy: null })
    const page = await admin.pageReports({ limit: 100 })
    expect(page.items.find(i => i.id === r.report?.id)?.damaged).toBe(true)
  })

  test('an unknown id is not found and a member cannot build the handle', async () => {
    const db = getDb()
    const admin = createAdminData(db, await addUser(db, 'admin'))
    expect(await admin.readReport(crypto.randomUUID())).toBeUndefined()
    expect(() => createAdminData(db, { id: 'x', role: 'member' })).toThrow()
  })
})

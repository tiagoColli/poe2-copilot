import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { addUser, text, useScratchDb } from './int-support.ts'
import { createSystemData } from './system.ts'
import { createUserData } from './user-data.ts'
import { messageReports } from '../schema/index.ts'

const getDb = useScratchDb()

async function report() {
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
  return { db, system: createSystemData(db), id: made?.report.id ?? '' }
}

describe('markReportEvalCase', () => {
  test('marks a report as turned into an eval case, shows it and clears it', async () => {
    const { db, system, id } = await report()
    expect(await system.markReportEvalCase(id, 'kb-reported-12')).toMatchObject(
      {
        found: true,
      },
    )
    const [marked] = await db
      .select()
      .from(messageReports)
      .where(eq(messageReports.id, id))
    expect(marked?.evalCaseId).toBe('kb-reported-12')
    expect(marked?.evalMarkedAt).toBeInstanceOf(Date)
    await system.markReportEvalCase(id, null)
    const [cleared] = await db
      .select()
      .from(messageReports)
      .where(eq(messageReports.id, id))
    expect(cleared?.evalCaseId).toBeNull()
    expect(cleared?.evalMarkedAt).toBeNull()
  })

  test('refuses an unknown report', async () => {
    const { system } = await report()
    expect(
      await system.markReportEvalCase(
        '0195f8a0-0000-7000-8000-00000000ffff',
        'kb-q1',
      ),
    ).toEqual({ found: false })
    expect(await system.markReportEvalCase('not-a-uuid', 'kb-q1')).toEqual({
      found: false,
    })
  })

  test('touches no other column', async () => {
    const { db, system, id } = await report()
    const [before] = await db
      .select()
      .from(messageReports)
      .where(eq(messageReports.id, id))
    await system.markReportEvalCase(id, 'e1-05:q1')
    const [after] = await db
      .select()
      .from(messageReports)
      .where(eq(messageReports.id, id))
    expect({ ...after, evalCaseId: null, evalMarkedAt: null }).toEqual({
      ...before,
      evalCaseId: null,
      evalMarkedAt: null,
    })
  })

  test('the database refuses a case id of the wrong shape', async () => {
    const { db, id } = await report()
    await expect(
      db
        .update(messageReports)
        .set({ evalCaseId: 'Has Spaces' })
        .where(eq(messageReports.id, id)),
    ).rejects.toThrow()
  })
})

import { createLogger } from '@poe2/core'
import { dataForSession } from '@poe2/db/chat'
import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { ApiError } from './api.ts'
import { createConversationService } from './conversation-service.ts'
import { addChatUser, useChatDb } from './test-db.ts'
import type { TurnControl } from './turn-control.ts'

const getDb = useChatDb()
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

function serviceFor(
  user: Awaited<ReturnType<typeof addChatUser>>,
  turns?: TurnControl,
) {
  return createConversationService({
    data: dataForSession(getDb(), user),
    logger,
    ...(turns && { turns }),
  })
}

describe('the conversation service over the real data layer', () => {
  test('creates, lists, reads, renames and deletes a conversation', async () => {
    const user = await addChatUser(getDb())
    const service = serviceFor(user)
    const created = await service.create({ title: 'Boss tips' })
    expect((await service.list()).map(c => c.id)).toContain(created.id)
    expect((await service.read(created.id)).path).toEqual([])
    expect((await service.rename(created.id, 'New')).title).toBe('New')
    await service.remove(created.id)
    await expect(service.read(created.id)).rejects.toBeInstanceOf(ApiError)
  })

  test('a repeat send with the same client id stores one message', async () => {
    const user = await addChatUser(getDb())
    const service = serviceFor(user)
    const { id } = await service.create()
    const input = { conversationId: id, clientId: 'c1', text: 'a' }
    const [first, second] = await Promise.all([
      service.appendUserMessage(input),
      service.appendUserMessage(input),
    ])
    expect(first.message.id).toBe(second.message.id)
    expect((await service.read(id)).path).toHaveLength(1)
  })

  test('edit adds a user sibling and regenerate an assistant shell, and a conversation that just got a message sorts first', async () => {
    const user = await addChatUser(getDb())
    const service = serviceFor(user)
    const first = await service.create()
    const second = await service.create()
    const sent = await service.appendUserMessage({
      conversationId: first.id,
      clientId: 'c1',
      text: 'a',
    })
    expect((await service.list())[0]?.id).toBe(first.id)
    const edited = await service.edit({
      conversationId: first.id,
      messageId: sent.message.id,
      clientId: 'e1',
      text: 'b',
    })
    expect(edited.path[0]?.id).not.toBe(sent.message.id)
    expect(second.id).not.toBe(first.id)
    const data = dataForSession(getDb(), user)
    const answer = await data.messages.append({
      conversationId: first.id,
      parentId: edited.path[0]?.id ?? '',
      role: 'assistant',
      parts: [{ type: 'text', text: 'x' }],
    })
    const regenerated = await service.regenerate({
      conversationId: first.id,
      messageId: answer?.message.id ?? '',
    })
    expect(regenerated.path.at(-1)).toMatchObject({
      status: 'interrupted',
      parts: [],
    })
  })

  test('a streaming message with no running turn reads as interrupted', async () => {
    const user = await addChatUser(getDb())
    const service = serviceFor(user)
    const { id } = await service.create()
    const sent = await service.appendUserMessage({
      conversationId: id,
      clientId: 'c1',
      text: 'a',
    })
    await dataForSession(getDb(), user).messages.append({
      conversationId: id,
      parentId: sent.message.id,
      role: 'assistant',
      parts: [],
      status: 'streaming',
    })
    expect((await service.read(id)).path.map(m => m.status)).toEqual([
      'complete',
      'interrupted',
    ])
  })

  test('deleting during a running turn waits for it and leaves no orphan rows', async () => {
    const user = await addChatUser(getDb())
    const log: string[] = []
    const running = new Set<string>()
    const turns: TurnControl = {
      isRunning: id => running.has(id),
      stop: async id => {
        await new Promise(resolve => setTimeout(resolve, 20))
        running.delete(id)
        log.push('saved')
        return true
      },
    }
    const service = serviceFor(user, turns)
    const { id } = await service.create()
    await service.appendUserMessage({
      conversationId: id,
      clientId: 'c1',
      text: 'a',
    })
    running.add(id)
    await service.remove(id)
    expect(log).toEqual(['saved'])
    const left = await getDb().execute(
      `select count(*)::int as n from messages where conversation_id = '${id}'`,
    )
    expect(left.rows[0]).toEqual({ n: 0 })
  })

  test("another user's conversation is not found", async () => {
    const owner = await addChatUser(getDb())
    const other = await addChatUser(getDb())
    const { id } = await serviceFor(owner).create()
    await expect(serviceFor(other).read(id)).rejects.toMatchObject({
      status: 404,
    })
  })
})

describe('an archived conversation over the real data layer', () => {
  test('reads as archived, with its summary and no messages, while a live one reads as live', async () => {
    const db = getDb()
    const user = await addChatUser(db)
    const service = serviceFor(user)
    const live = await service.create({ title: 'Live' })
    const old = await service.create({ title: 'Old' })
    await service.appendUserMessage({
      conversationId: old.id,
      clientId: 'c1',
      text: 'hi',
    })
    await db.execute(sql`
      insert into conversation_summaries (user_id, conversation_id, summary, covered_until)
      values (${user.id}, ${old.id}, 'We compared armour.', now())`)
    await db.execute(
      sql`delete from messages where conversation_id = ${old.id}`,
    )
    await db.execute(
      sql`update conversations set archived_at = now(), current_message_id = null where id = ${old.id}`,
    )

    const archived = await service.read(old.id)
    expect(archived).toMatchObject({
      archived: true,
      summary: 'We compared armour.',
      path: [],
    })
    expect(archived.conversation.title).toBe('Old')
    await expect(
      service.appendUserMessage({
        conversationId: old.id,
        clientId: 'c2',
        text: 'more',
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect(await service.read(live.id)).toMatchObject({
      archived: false,
      summary: null,
    })
  })
})

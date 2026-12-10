import { sql } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import { withRollback } from '../testing.ts'
import { addUser, text, useScratchDb } from './int-support.ts'
import { sampleItem } from './test-support.ts'
import { createUserData } from './user-data.ts'

const getDb = useScratchDb()

describe('conversations', () => {
  test('create, list newest first and only mine, get, rename, delete', async () => {
    await withRollback(getDb(), async tx => {
      const [a, b] = [await addUser(tx), await addUser(tx)]
      const mine = createUserData(tx, a)
      const theirs = createUserData(tx, b)
      const first = await mine.conversations.create({ title: 'one' })
      const second = await mine.conversations.create()
      await theirs.conversations.create()

      expect(second.titleSetByUser).toBe(false)
      expect(second.title).toBeNull()
      const list = await mine.conversations.list()
      expect(list.map(c => c.id)).toEqual([second.id, first.id])
      expect((await mine.conversations.get(first.id))?.title).toBe('one')

      const renamed = await mine.conversations.rename(first.id, 'two')
      expect(renamed).toMatchObject({ title: 'two', titleSetByUser: true })
      expect(await mine.conversations.delete(first.id)).toBe(true)
      expect(await mine.conversations.delete(first.id)).toBe(false)
      expect(await mine.conversations.get(first.id)).toBeUndefined()
    })
  })

  test('list honours the limit and orders by updated_at then id', async () => {
    await withRollback(getDb(), async tx => {
      const user = await addUser(tx)
      const data = createUserData(tx, user)
      const made = []
      for (let i = 0; i < 3; i += 1)
        made.push(await data.conversations.create())
      const page = await data.conversations.list({ limit: 2 })
      expect(page).toHaveLength(2)
      const all = await data.conversations.list()
      const sorted = [...all].sort(
        (x, y) =>
          y.updatedAt.getTime() - x.updatedAt.getTime() ||
          (x.id < y.id ? 1 : -1),
      )
      expect(all.map(c => c.id)).toEqual(sorted.map(c => c.id))
      expect(made).toHaveLength(3)
    })
  })

  test('a generated title is set only when there is no title and the user did not name it', async () => {
    await withRollback(getDb(), async tx => {
      const data = createUserData(tx, await addUser(tx))
      const fresh = await data.conversations.create()
      expect(await data.conversations.setGeneratedTitle(fresh.id, 'Auto')).toBe(
        true,
      )
      expect(
        await data.conversations.setGeneratedTitle(fresh.id, 'Again'),
      ).toBe(false)
      const named = await data.conversations.create()
      await data.conversations.rename(named.id, 'Mine')
      expect(await data.conversations.setGeneratedTitle(named.id, 'Auto')).toBe(
        false,
      )
      expect((await data.conversations.get(named.id))?.title).toBe('Mine')
    })
  })

  test('view returns the conversation, its path, no problems, not archived, no summary', async () => {
    await withRollback(getDb(), async tx => {
      const data = createUserData(tx, await addUser(tx))
      const conversation = await data.conversations.create()
      await data.messages.append({
        conversationId: conversation.id,
        role: 'user',
        parts: text('hi'),
      })
      const view = await data.conversations.view(conversation.id)
      expect(view?.conversation.id).toBe(conversation.id)
      expect(view?.path).toHaveLength(1)
      expect(view?.problems).toEqual([])
      expect(view?.archived).toBe(false)
      expect(view?.summary).toBeNull()
    })
  })

  test('an archived conversation takes no message, tool call or pasted item', async () => {
    await withRollback(getDb(), async tx => {
      const data = createUserData(tx, await addUser(tx))
      const conversation = await data.conversations.create()
      const ask = await data.messages.append({
        conversationId: conversation.id,
        role: 'user',
        parts: text('hi'),
      })
      await tx.execute(
        sql`update conversations set archived_at = now() where id = ${conversation.id}`,
      )
      expect(
        await data.messages.append({
          conversationId: conversation.id,
          role: 'user',
          parts: text('again'),
        }),
      ).toBeUndefined()
      expect(
        await data.toolCalls.record({
          conversationId: conversation.id,
          messageId: ask?.message.id ?? '',
          toolCallId: 't1',
          name: 'ping',
          arguments: {},
        }),
      ).toBeUndefined()
      await expect(
        data.pastedItems.insertMany(conversation.id, [sampleItem()]),
      ).rejects.toThrow('conversation not found')
    })
  })
})

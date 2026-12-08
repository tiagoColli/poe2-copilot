import diagnosticsChannel from 'node:diagnostics_channel'
import net from 'node:net'
import { createLogger, loadDatabaseConfig, loadEnvFile } from '@poe2/core'
import { parseGuideLinkList } from '@poe2/core'
import {
  docs,
  GUIDE_LINK_SOURCE,
  importGuideLinks,
  setGameVersion,
  type Db,
} from '@poe2/db'
import { createTestDb, withRollback } from '@poe2/db/testing'
import { afterAll, describe, expect, test, vi } from 'vitest'
import type { ToolContext } from './define.ts'
import { ToolError } from './define.ts'
import { registry } from './index.ts'
import { testToolContext } from './test-context.ts'

loadEnvFile(process.env)
const handle = createTestDb(loadDatabaseConfig(process.env))
const { db } = handle

vi.setConfig({ testTimeout: 30_000 })

afterAll(async () => {
  await handle.close()
})

const silent = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })

const list = {
  links: [
    {
      url: 'https://guides.example.com/poe2/a',
      title: 'Guide A',
      guideType: 'build',
      gameVersion: '0.5.5',
      note: 'Strong start.',
    },
    {
      url: 'https://guides.example.com/poe2/b',
      title: 'Guide B',
      guideType: 'crafting',
    },
  ],
}

async function stored(tx: Db) {
  const rows = await tx
    .select({
      source: docs.source,
      sourceKey: docs.sourceKey,
      status: docs.status,
    })
    .from(docs)
  return rows
    .filter(row => row.source === GUIDE_LINK_SOURCE)
    .map(({ sourceKey, status }) => ({ sourceKey, status }))
    .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey))
}

function call(tx: Db, input: unknown, overrides: Partial<ToolContext> = {}) {
  return registry.call(
    'import_guide_links',
    input,
    testToolContext({ db: tx, ...overrides }),
  )
}

describe('import_guide_links', () => {
  test('T1 a list from the tool is stored unreviewed', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', new Date('2026-09-01'), silent)
      const result = await call(tx, list)
      expect(result).toEqual({
        kind: 'ok',
        value: {
          inserted: 2,
          updated: 0,
          unchanged: 0,
          skipped: 0,
          status: 'unreviewed',
        },
      })
      expect(await stored(tx)).toEqual([
        {
          sourceKey: 'https://guides.example.com/poe2/a',
          status: 'unreviewed',
        },
        {
          sourceKey: 'https://guides.example.com/poe2/b',
          status: 'unreviewed',
        },
      ])
    })
  })

  test('T9 a link already reviewed is left as it is and counted skipped', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', new Date('2026-09-01'), silent)
      const parsed = parseGuideLinkList(list)
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems))
      await importGuideLinks(tx, parsed.list, { status: 'reviewed' })
      const result = await call(tx, {
        links: [{ ...list.links[0], title: 'Changed in chat' }],
      })
      expect(result).toEqual({
        kind: 'ok',
        value: {
          inserted: 0,
          updated: 0,
          unchanged: 0,
          skipped: 1,
          status: 'unreviewed',
        },
      })
      const rows = await tx
        .select({ key: docs.sourceKey, title: docs.title, status: docs.status })
        .from(docs)
      expect(
        rows.find(row => row.key === 'https://guides.example.com/poe2/a'),
      ).toMatchObject({ title: 'Guide A', status: 'reviewed' })
    })
  })

  test('T11 a link the chat added can be corrected by the chat', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', new Date('2026-09-01'), silent)
      await call(tx, list)
      const result = await call(tx, {
        links: [{ ...list.links[1], title: 'Guide B, fixed' }],
      })
      expect(result).toEqual({
        kind: 'ok',
        value: {
          inserted: 0,
          updated: 1,
          unchanged: 0,
          skipped: 0,
          status: 'unreviewed',
        },
      })
    })
  })

  test('T5 an unknown version is a tool error naming the link', async () => {
    await withRollback(db, async tx => {
      const error = await call(tx, {
        links: [{ ...list.links[1], gameVersion: '0.5.3' }],
      }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(ToolError)
      expect((error as Error).message).toContain('links[0]')
      expect((error as Error).message).toContain('0.5.3')
      expect(await stored(tx)).toEqual([])
    })
  })

  test('T6 the tool calls no source, makes no HTTP request and opens no socket', async () => {
    await withRollback(db, async tx => {
      await setGameVersion(tx, '0.5.5', new Date('2026-09-01'), silent)
      const calls: string[] = []
      const spy: ToolContext['sources'] = {
        fetch: () => {
          calls.push('fetch')
          return Promise.reject(new Error('no fetch'))
        },
        fetchRaw: () => {
          calls.push('fetchRaw')
          return Promise.reject(new Error('no fetchRaw'))
        },
        parse: () => {
          calls.push('parse')
          throw new Error('no parse')
        },
      }
      const connect = vi.spyOn(net.Socket.prototype, 'connect')
      const fetch = vi.spyOn(globalThis, 'fetch')
      const requests: unknown[] = []
      const onRequest = (message: unknown) => requests.push(message)
      diagnosticsChannel.subscribe('undici:request:create', onRequest)
      try {
        const result = await call(tx, list, { sources: spy })
        expect(result.kind).toBe('ok')
        expect(calls).toEqual([])
        expect(connect).not.toHaveBeenCalled()
        expect(fetch).not.toHaveBeenCalled()
        expect(requests).toEqual([])
      } finally {
        diagnosticsChannel.unsubscribe('undici:request:create', onRequest)
        fetch.mockRestore()
        connect.mockRestore()
      }
    })
  })
})

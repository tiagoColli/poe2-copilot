import { ConfigError, createLogger, loadConfig } from '@poe2/core'
import type { Db } from '@poe2/db'
import { defaultSkillCatalog, createRegistry } from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { ToolRuntime } from '../run-tool.ts'
import { denyAll } from './app.ts'
import { scriptedModel, testClient } from './test-model.ts'
import { startTestChat, type TestChat } from './test-server.ts'
import { wireChat, type WireChatDeps } from './wire.ts'

const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const config = loadConfig({ HTTP_CONTACT: 'dev@example.com' })
const runtime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}

let chat: TestChat | undefined
afterEach(async () => {
  await chat?.close()
  chat = undefined
})

async function deps(over: Partial<WireChatDeps> = {}): Promise<WireChatDeps> {
  return {
    db: {} as unknown as Db,
    config,
    logger,
    model: testClient(scriptedModel([])),
    registry: createRegistry([]),
    runtime,
    catalog: await defaultSkillCatalog(),
    system: {
      interruptStreamingMessages: () =>
        Promise.resolve({ messages: 0, toolCalls: 0 }),
    },
    ...over,
  }
}

describe('wireChat', () => {
  test('every route it adds declares an access, and none is public', async () => {
    const { routes } = wireChat(await deps())
    expect(routes.length).toBeGreaterThan(0)
    for (const route of routes) {
      expect(
        ['session', 'admin'],
        `${route.method} ${route.pattern}`,
      ).toContain(route.access)
    }
  })

  test('every route answers 401 without a session, also an unknown path', async () => {
    const { routes } = wireChat(await deps())
    chat = await startTestChat({ authorize: denyAll, routes })
    const statuses: [string, number][] = []
    for (const route of routes) {
      const path = route.pattern.replace(':messageId', 'm').replace(':id', 'c')
      const response = await fetch(`${chat.url}${path}`, {
        method: route.method,
      })
      statuses.push([`${route.method} ${route.pattern}`, response.status])
    }
    expect(statuses.filter(([, status]) => status !== 401)).toEqual([])
    expect((await fetch(`${chat.url}/api/nope`)).status).toBe(401)
  })

  test('mounts the conversation, chat, usage and stream-check routes', async () => {
    const { routes } = wireChat(await deps())
    const names = routes.map(route => `${route.method} ${route.pattern}`)
    expect(names).toEqual(
      expect.arrayContaining([
        'POST /api/conversations',
        'GET /api/conversations/:id',
        'POST /api/chat',
        'POST /api/chat/:id/stop',
        'GET /api/usage',
        'GET /api/admin/usage',
        'GET /api/admin/stream-check',
      ]),
    )
  })

  test('throws a ConfigError when the model calls do not exceed the tool rounds', async () => {
    const bad = loadConfig({
      HTTP_CONTACT: 'dev@example.com',
      CHAT_TOOL_ROUNDS: '5',
      CHAT_MODEL_CALLS: '5',
    })
    const base = await deps()
    expect(() => wireChat({ ...base, config: bad })).toThrow(ConfigError)
  })

  test('start recovery runs once and a failing store does not stop the start', async () => {
    const interrupt = vi.fn().mockRejectedValue(new Error('no database'))
    const wired = wireChat(
      await deps({ system: { interruptStreamingMessages: interrupt } }),
    )
    for (const hook of wired.onStart) await hook()
    expect(interrupt).toHaveBeenCalledTimes(1)
  })

  test('shutdown with no running turn returns at once and refuses new turns', async () => {
    const wired = wireChat(await deps())
    for (const hook of wired.beforeClose) await hook()
    expect(wired.turns.claim('c')).toEqual({
      ok: false,
      reason: 'shutting_down',
    })
  })
})

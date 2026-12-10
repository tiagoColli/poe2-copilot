import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''
const schemaDir = join(root, 'packages/db/src/schema')

async function ruleIds(filePath: string, text: string): Promise<string[]> {
  const eslint = new ESLint({ cwd: root })
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  return (result?.messages ?? [])
    .filter(message => message.ruleId === 'no-restricted-imports')
    .map(message => message.message)
}

async function syntaxMessages(filePath: string, text: string) {
  const eslint = new ESLint({ cwd: root })
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  return (result?.messages ?? [])
    .filter(message => message.ruleId === 'no-restricted-syntax')
    .map(message => message.message)
}

const refused = (messages: string[], word: string) =>
  messages.filter(message => message.includes(word))

const ADMIN = `import { createAdminData } from '@poe2/db/admin'\nexport const x = createAdminData\n`
const SYSTEM = `import { createSystemData } from '@poe2/db/system'\nexport const x = createSystemData\n`
const UNDICI = `import { request } from 'undici'
export const x = request
`

function ownedSchema(file: string) {
  return `import { t } from '../../../db/src/schema/${file}'\nexport const x = t\n`
}

const namedFromIndex = `import { messages } from '../../../db/src/schema/index.ts'\nexport const x = messages\n`
const namespaceFromIndex = `import * as schema from '../../../db/src/schema/index.ts'\nexport const x = schema\n`

describe('the exception modules stay behind their allow-lists', () => {
  test('a tool cannot import the system or the admin module, or an owned table', async () => {
    const file = 'packages/tools/src/ping.ts'
    expect(refused(await ruleIds(file, SYSTEM), 'createUserData')).toHaveLength(
      1,
    )
    expect(refused(await ruleIds(file, ADMIN), 'createUserData')).toHaveLength(
      1,
    )
    expect(await ruleIds(file, namedFromIndex)).toHaveLength(1)
    expect(await ruleIds(file, namespaceFromIndex)).toHaveLength(1)
  }, 60_000)

  test('a tool still cannot import undici', async () => {
    expect(
      (
        await ruleIds(
          'packages/tools/src/ping.ts',
          `import { request } from 'undici'\nexport const x = request\n`,
        )
      ).length,
    ).toBeGreaterThan(0)
  }, 60_000)

  test('a job may import the system module, not the admin one, and still not undici', async () => {
    const file = 'packages/jobs/src/run.ts'
    expect(await ruleIds(file, SYSTEM)).toEqual([])
    expect(await ruleIds(file, ADMIN)).toHaveLength(1)
    expect((await ruleIds(file, UNDICI)).length).toBeGreaterThan(0)
  }, 60_000)

  test('the worker and the chat start file may import the system module', async () => {
    for (const file of [
      'apps/server/src/worker.ts',
      'apps/server/src/start.ts',
    ]) {
      expect(await ruleIds(file, SYSTEM)).toEqual([])
      expect(await ruleIds(file, ADMIN)).toHaveLength(1)
    }
  }, 60_000)

  test('a route file cannot import either module', async () => {
    const file = 'apps/server/src/chat/api.ts'
    expect(await ruleIds(file, SYSTEM)).toHaveLength(1)
    expect(await ruleIds(file, ADMIN)).toHaveLength(1)
  }, 60_000)

  test('a route file cannot load either module, or an owned schema file, with import()', async () => {
    const file = 'apps/server/src/chat/api.ts'
    for (const source of [
      '@poe2/db/system',
      '@poe2/db/admin',
      '../../../db/src/schema/conversations.ts',
      '../../../db/src/schema/index.ts',
    ]) {
      expect(
        await syntaxMessages(
          file,
          `export const m = await import('${source}')
`,
        ),
        source,
      ).toHaveLength(1)
    }
  }, 60_000)

  test('a route file cannot reach the system or admin module by a relative path', async () => {
    const file = 'apps/server/src/chat/api.ts'
    for (const name of ['system', 'admin']) {
      expect(
        await ruleIds(
          file,
          `import { x } from '../../../db/src/chat/${name}.ts'
export { x }
`,
        ),
        name,
      ).toHaveLength(1)
    }
  }, 60_000)

  test('the worker and start file may load the system module with import(), not the admin one', async () => {
    const system = `export const m = await import('@poe2/db/system')
`
    const admin = `export const m = await import('@poe2/db/admin')
`
    for (const file of [
      'apps/server/src/worker.ts',
      'apps/server/src/start.ts',
    ]) {
      expect(await syntaxMessages(file, system)).toEqual([])
      expect(await syntaxMessages(file, admin)).toHaveLength(1)
    }
  }, 60_000)

  test('an inline eslint-disable does not lift the ban', async () => {
    const text = `// eslint-disable-next-line no-restricted-imports\n${SYSTEM}`
    expect(await ruleIds('apps/server/src/chat/api.ts', text)).toHaveLength(1)
  }, 60_000)
})

describe('owned tables stay behind the data layer', () => {
  test('a route file cannot import an owned table by name or by namespace', async () => {
    const file = 'apps/server/src/chat/api.ts'
    expect(await ruleIds(file, namedFromIndex)).toHaveLength(1)
    expect(await ruleIds(file, namespaceFromIndex)).toHaveLength(1)
  }, 60_000)

  test('the data layer itself may import them', async () => {
    expect(
      await ruleIds('packages/db/src/chat/scope.ts', namedFromIndex),
    ).toEqual([])
  }, 60_000)

  test('every owned schema file is banned outside chat/ in a route file', async () => {
    const files = readdirSync(schemaDir).filter(
      name =>
        name.endsWith('.ts') &&
        !name.includes('.test.') &&
        name !== 'index.ts' &&
        name !== 'checks.ts' &&
        !name.startsWith('ref-'),
    )
    const owned: string[] = []
    for (const file of files) {
      const module = (await import(
        pathToFileURL(join(schemaDir, file)).href
      )) as Record<string, unknown>
      for (const value of Object.values(module)) {
        if (!is(value, PgTable)) continue
        const columns = getTableConfig(value).columns
        const hasUserColumn = columns.some(column =>
          /user_?id$/i.test(column.name),
        )
        const authTable = ['sessions', 'accounts', 'invites'].includes(
          getTableConfig(value).name,
        )
        if (hasUserColumn && !authTable) owned.push(file)
      }
    }
    expect([...new Set(owned)].sort()).toEqual([
      'conversation-summaries.ts',
      'conversations.ts',
      'memory-reviews.ts',
      'message-feedback.ts',
      'message-reports.ts',
      'model-calls.ts',
      'pasted-items.ts',
      'tool-calls.ts',
      'user-memory.ts',
    ])
    for (const file of new Set(owned)) {
      expect(
        await ruleIds('apps/server/src/chat/api.ts', ownedSchema(file)),
        file,
      ).toHaveLength(1)
    }
  }, 60_000)
})

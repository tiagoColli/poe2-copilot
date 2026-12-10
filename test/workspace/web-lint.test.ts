import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''
const eslint = new ESLint({ cwd: root })
const TIMEOUT = 60_000

/** How often `ruleId` fires on `text` linted as `filePath` (an existing file). */
async function reported(filePath: string, text: string): Promise<number> {
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  const messages = result?.messages ?? []
  const fatal = messages.find(message => message.fatal === true)
  if (fatal !== undefined) {
    throw new Error(`lint probe ${filePath} did not parse: ${fatal.message}`)
  }
  return messages.filter(message => message.ruleId === 'no-restricted-imports')
    .length
}

const UI_FILE = 'apps/web/src/chat/ui/composer.tsx'
const MARKDOWN_FILE = 'apps/web/src/markdown/link-policy.ts'
const SCREEN_FILE = 'apps/web/src/chat/conversation-screen.tsx'

const logicImports = [
  [
    '@tanstack/react-router',
    "import { useNavigate } from '@tanstack/react-router'\nexport const n = useNavigate",
  ],
  [
    '@tanstack/react-query',
    "import { useQuery } from '@tanstack/react-query'\nexport const q = useQuery",
  ],
  [
    '@ai-sdk/react',
    "import { useChat } from '@ai-sdk/react'\nexport const c = useChat",
  ],
  [
    'the api folder',
    "import { paths } from '../../api/paths'\nexport const p = paths",
  ],
  ['undici', "import { fetch } from 'undici'\nexport const f = fetch"],
  ['node:net', "import { connect } from 'node:net'\nexport const c = connect"],
] as const

const serverImports = [
  [
    '@poe2/tools',
    "import { registry } from '@poe2/tools'\nexport const r = registry",
  ],
  [
    '@poe2/core',
    "import { loadConfig } from '@poe2/core'\nexport const c = loadConfig",
  ],
  [
    '@poe2/db',
    "import { createDb } from '@poe2/db'\nexport const d = createDb",
  ],
  [
    '@poe2/db/chat',
    "import { createUserData } from '@poe2/db/chat'\nexport const d = createUserData",
  ],
] as const

describe('the browser bundle', () => {
  test.each(serverImports)(
    'anywhere in apps/web/src refuses %s',
    async (_name, text) => {
      expect(await reported(SCREEN_FILE, text)).toBeGreaterThan(0)
      expect(await reported(UI_FILE, text)).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  test(
    'imports only the shared schemas and still refuses undici',
    async () => {
      const shared =
        "import { originSchema } from '@poe2/shapes'\nexport const o = originSchema"
      expect(await reported(SCREEN_FILE, shared)).toBe(0)
      const network = "import { fetch } from 'undici'\nexport const f = fetch"
      expect(await reported(SCREEN_FILE, network)).toBeGreaterThan(0)
    },
    TIMEOUT,
  )
})

describe('the presentation boundary', () => {
  test.each(logicImports)(
    'chat/ui refuses %s',
    async (_name, text) => {
      expect(await reported(UI_FILE, text)).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  test.each(logicImports)(
    'markdown refuses %s',
    async (_name, text) => {
      expect(await reported(MARKDOWN_FILE, text)).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  test(
    'the screens that hold the logic may import the router and the hooks',
    async () => {
      const text =
        "import { useNavigate } from '@tanstack/react-router'\nimport { useChat } from '@ai-sdk/react'\nexport const x = [useNavigate, useChat]"
      expect(await reported(SCREEN_FILE, text)).toBe(0)
    },
    TIMEOUT,
  )

  test(
    'the presentation folders may import the shared schemas and the UI kit',
    async () => {
      const text =
        "import { turnErrorSchema } from '@poe2/shapes'\nimport { Button } from '@/components/ui/button'\nexport const x = [turnErrorSchema, Button]"
      expect(await reported(UI_FILE, text)).toBe(0)
    },
    TIMEOUT,
  )
})

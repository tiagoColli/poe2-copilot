import { join } from 'node:path'
import { findRepoRoot } from '@poe2/core'
import { ESLint } from 'eslint'
import { describe, expect, test } from 'vitest'

const root = findRepoRoot() ?? ''

const probe = `
import { request } from 'undici'
import { MockAgent } from 'undici/types/mock-agent'
import { connect } from 'node:net'
import { connect as tls } from 'tls'
import { constants } from 'node:http2'

export async function probe() {
  await fetch('https://x')
  await globalThis.fetch('https://x')
  await global.fetch('https://x')
  return [request, MockAgent, connect, tls, constants]
}
`

const restricted = new Set([
  'no-restricted-imports',
  'no-restricted-globals',
  'no-restricted-properties',
])

const serverProbe = `
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export function serve(): [typeof createServer, IncomingMessage?, AddressInfo?] {
  return [createServer]
}
`

async function restrictedRules(
  filePath: string,
  text = probe,
): Promise<string[]> {
  const eslint = new ESLint({ cwd: root })
  const [result] = await eslint.lintText(text, {
    filePath: join(root, filePath),
  })
  return (result?.messages ?? [])
    .map(message => message.ruleId ?? '')
    .filter(rule => restricted.has(rule))
    .sort()
}

describe('network access lint', () => {
  test('rejects fetch and raw network modules outside the core HTTP client', async () => {
    expect(await restrictedRules('apps/server/src/start.ts')).toEqual([
      'no-restricted-globals',
      'no-restricted-imports',
      'no-restricted-imports',
      'no-restricted-imports',
      'no-restricted-imports',
      'no-restricted-imports',
      'no-restricted-properties',
      'no-restricted-properties',
    ])
  }, 60_000)

  test.each(['apps/web/src/main.tsx', 'apps/web/vite.config.ts'])(
    'allows fetch in the web app and keeps the other network rules (%s)',
    async file => {
      expect(await restrictedRules(file)).toEqual([
        'no-restricted-imports',
        'no-restricted-imports',
        'no-restricted-imports',
        'no-restricted-imports',
        'no-restricted-imports',
      ])
    },
    60_000,
  )

  test('allows an inbound server outside the core HTTP client', async () => {
    expect(
      await restrictedRules('apps/server/src/start.ts', serverProbe),
    ).toEqual([])
  }, 60_000)

  test('allows tests to call the local server', async () => {
    expect(await restrictedRules('apps/server/src/http.test.ts')).toEqual([])
  }, 60_000)

  test('allows them inside packages/core/src/http', async () => {
    expect(await restrictedRules('packages/core/src/http/client.ts')).toEqual(
      [],
    )
  }, 60_000)
})

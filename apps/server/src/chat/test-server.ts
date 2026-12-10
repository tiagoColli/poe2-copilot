import type { AddressInfo } from 'node:net'
import {
  createLogger,
  loadConfig,
  loggerSettings,
  type Logger,
} from '@poe2/core'
import { capture, type Capture } from '@poe2/core/testing'
import { sendJson } from '../http-json.ts'
import {
  handleApi,
  type ApiRoute,
  type ApiUser,
  type Authorize,
} from './api.ts'
import { createChatServer } from './http.ts'
import type { WebFiles } from './web-files.ts'

const USER_ID_HEADER = 'x-test-user-id'
const USER_ROLE_HEADER = 'x-test-user-role'

/** Request headers that make `startTestChat`'s default `authorize` see `user`. */
export function asUser(user: ApiUser): Record<string, string> {
  return { [USER_ID_HEADER]: user.id, [USER_ROLE_HEADER]: user.role }
}

function testUser(
  headers: Record<string, string | string[] | undefined>,
): ApiUser | undefined {
  const id = headers[USER_ID_HEADER]
  const role = headers[USER_ROLE_HEADER]
  if (typeof id !== 'string' || (role !== 'member' && role !== 'admin'))
    return undefined
  return { id, role }
}

/** Test-only: trusts the user headers, with the same refusals as the real gate. */
const headerAuthorize: Authorize = (req, res, access) => {
  const user = testUser(req.headers)
  if (access === 'public') return Promise.resolve(user)
  if (user === undefined) {
    sendJson(res, 401, { error: 'unauthorized' })
  } else if (access === 'admin' && user.role !== 'admin') {
    sendJson(res, 403, { error: 'forbidden' })
    return Promise.resolve(undefined)
  }
  return Promise.resolve(user)
}

export type TestChat = {
  url: string
  port: number
  logs: Capture
  close: () => Promise<void>
}

export type TestChatOptions<Data> = {
  routes: readonly ApiRoute<Data>[]
  authorize?: Authorize
  context?: (user: ApiUser) => Data
  web?: WebFiles
  logger?: Logger
}

/**
 * The chat server on a free port with the given routes, for route tests. The
 * default `authorize` reads the user from `asUser` headers; pass another to
 * test the real gate.
 */
export async function startTestChat<Data = undefined>({
  routes,
  authorize = headerAuthorize,
  context,
  web,
  logger,
}: TestChatOptions<Data>): Promise<TestChat> {
  const logs = capture()
  const log =
    logger ??
    createLogger(
      loggerSettings(
        loadConfig({ HTTP_CONTACT: 'dev@example.com', NODE_ENV: 'test' }),
      ),
      logs.stream,
    )
  const server = createChatServer({
    logger: log,
    ...(web && { web }),
    api: handleApi({
      authorize,
      routes,
      logger: log,
      ...(context && { context }),
    }),
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${String(port)}`,
    port,
    logs,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      }),
  }
}

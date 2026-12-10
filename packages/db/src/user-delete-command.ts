import {
  createLogger,
  findRepoRoot,
  loadDatabaseConfig,
  loadEnvFile,
  loggerSettings,
  type Logger,
} from '@poe2/core'
import { createDb } from './client.ts'
import { LastAdminDeleteError, UserNotFoundError } from './chat/errors.ts'
import { createSystemData, type SystemData } from './chat/system.ts'
import { describeError } from './migrate.ts'

export const usage =
  'usage: pnpm user:delete <email> [--yes]\n' +
  '  without --yes it only prints what would be deleted'

type Door = Pick<
  SystemData,
  'userByEmail' | 'previewUserDeletion' | 'deleteUser'
>

export type DeleteUserOptions = {
  argv: readonly string[]
  system: Door
  stdout?: (message: string) => void
  stderr?: (message: string) => void
}

/** The command without the database: 0 done or previewed, 1 refused or misused. */
export async function deleteUserCommand({
  argv,
  system,
  stdout = console.log,
  stderr = console.error,
}: DeleteUserOptions): Promise<number> {
  const yes = argv.includes('--yes')
  const rest = argv.filter(arg => arg !== '--yes')
  const [email, ...extra] = rest
  if (email === undefined || extra.length > 0 || email.startsWith('-')) {
    stderr(usage)
    return 1
  }
  const user = await system.userByEmail(email)
  if (user === undefined) {
    stderr(`no user with the email ${email}`)
    return 1
  }
  try {
    if (!yes) {
      const preview = await system.previewUserDeletion(user.id)
      stdout(
        `would delete ${preview.email} (${preview.role}) and ${JSON.stringify(preview.counts)}; run again with --yes`,
      )
      return 0
    }
    const done = await system.deleteUser(user.id)
    stdout(`deleted ${user.email} ${JSON.stringify(done.counts)}`)
    return 0
  } catch (error) {
    if (
      error instanceof UserNotFoundError ||
      error instanceof LastAdminDeleteError
    ) {
      stderr(error.message)
      return 1
    }
    throw error
  }
}

export type RunUserDeleteOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  destination?: Parameters<typeof createLogger>[1]
  stdout?: (message: string) => void
  stderr?: (message: string) => void
}

export async function runUserDelete({
  argv,
  env,
  root = findRepoRoot(),
  destination,
  stdout,
  stderr = console.error,
}: RunUserDeleteOptions): Promise<number> {
  try {
    loadEnvFile(env, root)
    const config = loadDatabaseConfig(env)
    const logger: Logger = createLogger(loggerSettings(config), destination)
    const handle = createDb(config.DATABASE_URL)
    try {
      return await deleteUserCommand({
        argv,
        system: createSystemData(handle.db, { logger }),
        ...(stdout === undefined ? {} : { stdout }),
        stderr,
      })
    } finally {
      await handle.close()
    }
  } catch (error) {
    stderr(describeError(error, env))
    return 1
  }
}

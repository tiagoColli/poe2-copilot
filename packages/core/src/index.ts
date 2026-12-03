export const name = 'core'

export {
  ConfigError,
  configSchema,
  loadConfig,
  parseConfig,
  secretKeys,
  type Config,
  type Env,
} from './config.ts'
export { findRepoRoot, loadEnvFile } from './env-file.ts'
export { logContext, withLogContext, type LogContext } from './log-context.ts'
export {
  createLogger,
  loggerSettings,
  scrubEnvSecrets,
  scrubSecrets,
  type Logger,
  type LoggerSettings,
} from './logger.ts'

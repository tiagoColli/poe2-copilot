export const name = 'core'

export {
  ConfigError,
  configSchema,
  databaseConfigSchema,
  loadConfig,
  loadDatabaseConfig,
  parseConfig,
  rawStoreConfigSchema,
  secretKeys,
  type Config,
  type DatabaseConfig,
  type Env,
  type RawStoreConfig,
} from './config.ts'
export { findRepoRoot, loadEnvFile } from './env-file.ts'
export {
  compareGameVersions,
  GameVersionLabelError,
  parseGameVersion,
  type GameVersionKind,
  type ParsedGameVersion,
} from './game-version.ts'
export { logContext, withLogContext, type LogContext } from './log-context.ts'
export {
  createLogger,
  loggerSettings,
  scrubEnvSecrets,
  scrubSecrets,
  type Logger,
  type LoggerSettings,
} from './logger.ts'
export * from './http/index.ts'
export * from './raw/index.ts'
export { appVersion } from './version.ts'

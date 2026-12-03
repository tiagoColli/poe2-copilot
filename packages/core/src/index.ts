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

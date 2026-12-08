import {
  createLogger,
  loadConfig,
  loadEnvFile,
  loggerSettings,
} from '@poe2/core'
import { createRuntime } from '../../../apps/server/src/runtime.ts'
import {
  abort,
  cache,
  concurrency,
  failures,
  hello,
  ids,
  modelOutput,
  parallel,
  record,
  thinking,
  toolCall,
} from './experiments.ts'
import { createSpikeFetch } from './fetch.ts'
import { OPENROUTER, type Setup } from './harness.ts'

function setup(): Setup {
  const env = { ...process.env }
  loadEnvFile(env)
  const apiKey = env.OPENROUTER_API_KEY
  if (!apiKey) {
    throw new Error(
      'OPENROUTER_API_KEY is not set: add it to the repo-root .env (owner decision: key and budget for the spike)',
    )
  }
  const config = loadConfig(env)
  const logger = createLogger({ ...loggerSettings(config), level: 'warn' })
  const runtime = createRuntime({ config, logger })
  return { apiKey, logger, runtime }
}

async function preflight({ apiKey, runtime }: Setup) {
  const response = await createSpikeFetch({ calls: [] })(`${OPENROUTER}/key`, {
    headers: { authorization: `Bearer ${apiKey}` },
  })
  const body = (await response.json()) as {
    data?: { limit_remaining?: number | null; usage?: number }
  }
  console.log('key', response.status, {
    limitRemaining: body.data?.limit_remaining,
    usage: body.data?.usage,
  })
  if (runtime.db === undefined) throw new Error('DATABASE_URL is not set')
  await runtime.db.execute('select 1')
  console.log('db ok')
}

const EXPERIMENTS: Record<string, (setup: Setup) => Promise<void>> = {
  preflight,
  hello,
  'tool-call': toolCall,
  parallel,
  ids,
  abort,
  concurrency,
  'model-output': modelOutput,
  cache,
  thinking,
  failures,
  record,
}

async function main(names: string[]) {
  const selected =
    names[0] === 'all'
      ? Object.keys(EXPERIMENTS).filter(name => name !== 'preflight')
      : names
  const unknown = selected.filter(name => !(name in EXPERIMENTS))
  if (selected.length === 0 || unknown.length > 0) {
    throw new Error(
      `usage: node run.ts <${Object.keys(EXPERIMENTS).join('|')}|all>...`,
    )
  }
  const context = setup()
  try {
    for (const name of selected) {
      console.log(`\n=== ${name}`)
      await EXPERIMENTS[name]?.(context)
    }
  } finally {
    await context.runtime.close()
  }
}

await main(process.argv.slice(2))

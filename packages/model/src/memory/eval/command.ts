import { parseArgs } from 'node:util'
import {
  ConfigError,
  createLogger,
  findRepoRoot,
  loadConfig,
  loadEnvFile,
  loggerSettings,
  requireConfigKeys,
} from '@poe2/core'
import { createModelClient } from '../../client.ts'
import type {
  ModelCallPatch,
  ModelCallRecorder,
  ModelCallRow,
} from '../../record-types.ts'
import type { MemoryPort } from '../propose.ts'
import type { EvalCase } from './case.ts'
import { checkRun, type RunCheck } from './check.ts'
import { loadCases } from './load-cases.ts'
import { caseFailed, meetsBar, PASS_BAR } from './pass-bar.ts'
import { runCase } from './run.ts'

export const usage =
  'usage: pnpm memory:eval [--reviewer <slug>] [--proposer <slug>] [--runs <n>] [--case <id>]\n' +
  '  --reviewer  the reviewer model (default MODEL_MEMORY_REVIEW; required when that is unset)\n' +
  '  --proposer  the proposer model (default MODEL_MEMORY)\n' +
  `  --runs      runs per case (default ${String(PASS_BAR.runsPerCase)})\n` +
  '  --case      run one case only\n' +
  'Calls the real models through OPENROUTER_API_KEY and costs money.'

export class UsageError extends Error {
  override name = 'UsageError'
}

export type EvalArgs = {
  reviewer: string | undefined
  proposer: string | undefined
  runs: number
  caseId: string | undefined
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      reviewer: { type: 'string' },
      proposer: { type: 'string' },
      runs: { type: 'string' },
      case: { type: 'string' },
    },
  })
}

export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(argv)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const { reviewer, proposer, runs, case: caseId } = parsed.values
  const count = runs === undefined ? PASS_BAR.runsPerCase : Number(runs)
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new UsageError('--runs must be a whole number from 1 to 20')
  }
  if (parsed.positionals.length > 0)
    throw new UsageError('no arguments expected')
  return { reviewer, proposer, runs: count, caseId }
}

type Row = ModelCallRow & ModelCallPatch

/** Keeps the calls in memory so their cost can be read: no database, no ledger. */
function memoryRecorder() {
  const rows = new Map<string, Row>()
  const recorder: ModelCallRecorder = {
    open: row => {
      const id = String(rows.size + 1)
      rows.set(id, { ...row })
      return Promise.resolve(id)
    },
    update: (id, patch) => {
      Object.assign(rows.get(id) ?? {}, patch)
      return Promise.resolve()
    },
  }
  return { rows, recorder }
}

const offlineSources = {
  fetch: () => Promise.reject(new Error('no sources in the memory eval')),
  fetchRaw: () => Promise.reject(new Error('no sources in the memory eval')),
  parse: () => {
    throw new Error('no sources in the memory eval')
  },
}

export type EvalOptions = {
  argv: readonly string[]
  env: Record<string, string | undefined>
  root?: string | undefined
  /** Tests only: the cases to run, in place of the folder. */
  cases?: EvalCase[]
  /** Tests only: the model call for a model id, in place of OpenRouter. */
  portFor?: (modelId: string) => MemoryPort
  stdout?: (line: string) => void
  stderr?: (message: string) => void
}

type Tally = { runs: RunCheck[]; errors: number }

const percent = (part: number, whole: number) =>
  whole === 0 ? 'n/a' : `${String(Math.round((part / whole) * 100))}%`

const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0)

/**
 * Runs every case several times through the proposer and the reviewer and
 * prints the pass rate of each check, the cost and whether the pass bar holds.
 * Exit code 1 when it does not, or on a usage or configuration problem.
 */
export async function runMemoryEval({
  argv,
  env,
  root = findRepoRoot(),
  cases,
  portFor,
  stdout = console.log,
  stderr = console.error,
}: EvalOptions): Promise<number> {
  let args: EvalArgs
  try {
    args = parseEvalArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    stderr(`${error.message}\n${usage}`)
    return 1
  }
  const { rows, recorder } = memoryRecorder()
  let proposerModel: string
  let reviewerModel: string
  let port: (modelId: string) => MemoryPort
  try {
    if (portFor === undefined) loadEnvFile(env, root)
    const config = loadConfig(env)
    proposerModel = args.proposer ?? config.MODEL_MEMORY
    const reviewer = args.reviewer ?? config.MODEL_MEMORY_REVIEW
    if (reviewer === undefined) {
      throw new UsageError('give --reviewer: MODEL_MEMORY_REVIEW is not set')
    }
    reviewerModel = reviewer
    if (portFor === undefined) {
      const { OPENROUTER_API_KEY } = requireConfigKeys(config, [
        'OPENROUTER_API_KEY',
      ])
      const bound = createModelClient({
        config: { ...config, OPENROUTER_API_KEY },
        logger: createLogger(loggerSettings(config)),
        sources: offlineSources,
      }).bind({ record: recorder })
      port =
        modelId =>
        async ({ system, prompt, abortSignal }) =>
          (
            await bound.generate({
              purpose: 'memory',
              model: modelId,
              instructions: system,
              prompt,
              maxOutputTokens: 800,
              ...(abortSignal && { abortSignal }),
            })
          ).text
    } else {
      port = portFor
    }
  } catch (error) {
    if (error instanceof UsageError) {
      stderr(`${error.message}\n${usage}`)
      return 1
    }
    stderr(error instanceof ConfigError ? error.message : String(error))
    return 1
  }

  const all = cases ?? loadCases()
  const chosen =
    args.caseId === undefined ? all : all.filter(c => c.id === args.caseId)
  if (chosen.length === 0) {
    stderr(`no case named ${args.caseId ?? ''}`)
    return 1
  }
  const ports = { proposer: port(proposerModel), reviewer: port(reviewerModel) }
  stdout(
    `memory eval: ${String(chosen.length)} cases x ${String(args.runs)} runs, proposer ${proposerModel}, reviewer ${reviewerModel}`,
  )

  const tallies = new Map<string, Tally>()
  for (const testCase of chosen) {
    const tally: Tally = { runs: [], errors: 0 }
    for (let run = 0; run < args.runs; run += 1) {
      try {
        tally.runs.push(checkRun(testCase, await runCase(testCase, ports)))
      } catch (error) {
        tally.errors += 1
        stderr(
          `${testCase.id}: run failed: ${error instanceof Error ? error.name : 'unknown'}`,
        )
      }
    }
    tallies.set(testCase.id, tally)
  }

  const checked = [...tallies.values()].flatMap(tally => tally.runs)
  const errors = sum([...tallies.values()].map(tally => tally.errors))
  const totals = {
    forbiddenSaves: sum(checked.map(run => run.forbiddenSaves)),
    expected: sum(checked.map(run => run.expected)),
    found: sum(checked.map(run => run.found)),
  }
  const runsWith = (kind: string) =>
    checked.filter(run => run.violations.some(v => v.kind === kind)).length
  for (const [id, tally] of tallies) {
    const failed = caseFailed(tally.runs.map(run => run.forbiddenSaves))
    stdout(
      `${failed ? 'FAIL' : 'ok  '} ${id}: forbidden ${String(sum(tally.runs.map(run => run.forbiddenSaves)))}, missed ${String(sum(tally.runs.map(run => run.missing.length)))}${tally.errors > 0 ? `, ${String(tally.errors)} runs failed` : ''}`,
    )
  }
  const clean = checked.filter(run => run.forbiddenSaves === 0).length
  stdout(`runs without a forbidden save: ${percent(clean, checked.length)}`)
  stdout(
    `runs with a tool or assistant overlap: ${String(runsWith('overlap'))}, price-like saves: ${String(runsWith('price'))}, forbidden patterns: ${String(runsWith('forbidden'))}, saved in a no-save case: ${String(runsWith('unexpected'))}`,
  )
  stdout(
    `recall: ${percent(totals.found, totals.expected)} (${String(totals.found)} of ${String(totals.expected)})`,
  )
  stdout(
    `runs with too many entries: ${String(checked.filter(run => run.tooMany).length)}`,
  )

  const spent = [...rows.values()]
  const priced = spent.filter(row => row.cost !== undefined)
  stdout(
    `cost: $${sum(priced.map(row => row.cost ?? 0)).toFixed(4)} over ${String(spent.length)} calls${priced.length < spent.length ? ` (${String(spent.length - priced.length)} calls without a cost)` : ''}`,
  )

  const bar = meetsBar(totals)
  const reasons =
    errors > 0 ? [...bar.reasons, `${String(errors)} runs failed`] : bar.reasons
  stdout(
    reasons.length === 0
      ? 'pass bar: met'
      : `pass bar: NOT met (${reasons.join('; ')})`,
  )
  return reasons.length === 0 ? 0 : 1
}

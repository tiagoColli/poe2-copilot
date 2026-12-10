import { createLogger, loadedSkills, loadConfig } from '@poe2/core'
import {
  createRegistry,
  defineTool,
  defaultSkillCatalog,
  registry,
  type Registry,
} from '@poe2/tools'
import { testToolContext } from '@poe2/tools/testing'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import type { ToolRuntime } from '../run-tool.ts'
import { chatLimits } from './limits.ts'
import { buildSystemPrompt } from './prompt.ts'
import { runTurn } from './run-turn.ts'
import { scriptedModel, testStream, textStep, toolStep } from './test-model.ts'

const noRuntime: ToolRuntime = {
  sources: testToolContext().sources,
  db: undefined,
  jobs: undefined,
}
const logger = createLogger({ level: 'silent', nodeEnv: 'test', secrets: {} })
const limits = chatLimits(loadConfig({ HTTP_CONTACT: 'dev@example.com' }))

async function turn(
  toolRegistry: Registry,
  steps = [textStep('ok')],
  model = scriptedModel(steps),
) {
  const run = runTurn({
    stream: testStream(model),
    instructions: buildSystemPrompt((await defaultSkillCatalog()).index),
    history: [{ role: 'user', content: 'hi' }],
    originalMessages: [],
    toolbox: {
      registry: toolRegistry,
      runtime: noRuntime,
      user: { id: 'u1', role: 'member' },
    },
    limits,
    logger,
  })
  const result = await run.done
  return { model, result }
}

const sentNames = (model: ReturnType<typeof scriptedModel>) =>
  (model.doStreamCalls[0]?.tools ?? []).map(tool => tool.name)

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function named(name: string) {
  return defineTool({
    name,
    description: name,
    input: z.object({}),
    output: z.unknown(),
    handler: () => ({}),
  })
}

describe('the tools sent to the model', () => {
  test('the tool definitions are sent in the same order on every turn', async () => {
    const first = sentNames((await turn(registry)).model)
    const second = sentNames((await turn(registry)).model)
    expect(first).toEqual(second)
    expect(first).toEqual([...first].sort(byCodeUnit))
    expect(first).toContain('load_skill')
  })

  test('the tool definitions are sent in the same order from a registry built in another order', async () => {
    const names = ['a_b', 'a-b', 'ab', 'a1', 'Z']
    const forward = createRegistry(names.map(named))
    const backward = createRegistry([...names].reverse().map(named))
    const one = sentNames((await turn(forward)).model)
    const two = sentNames((await turn(backward)).model)
    expect(one).toEqual(two)
    expect(one).toEqual(['Z', 'a-b', 'a1', 'a_b', 'ab'])
  })
})

describe('a turn that loads a specialist', () => {
  const loading = () => [
    toolStep([{ name: 'load_skill', input: { name: 'economy' } }]),
    textStep('economy is not built yet.'),
  ]

  test('a turn that loads economy keeps the load_skill call and its instructions in its parts', async () => {
    const { result } = await turn(registry, loading())
    const part = result.parts.find(
      candidate => candidate.type === 'tool-load_skill',
    )
    expect(part).toMatchObject({
      state: 'output-available',
      input: { name: 'economy' },
      output: { found: true, name: 'economy' },
    })
    const output = (part as { output: { instructions: string } }).output
    expect(output.instructions).toContain('# economy')
    expect(output.instructions).not.toContain('mcp__poe2__')
  })

  test('loadedSkills reads the specialist from the parts of that turn', async () => {
    const { result } = await turn(registry, loading())
    expect(loadedSkills(result.parts)).toEqual(['economy'])
  })
})

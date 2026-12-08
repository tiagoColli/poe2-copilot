import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { describe, expect, it } from 'vitest'
import { readEvidence, savedFiles, type Evidence } from './evidence.ts'

function apiKey(): string | undefined {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY
  const envFile = new URL('../../../.env', import.meta.url)
  if (!existsSync(envFile)) return undefined
  return parseEnv(readFileSync(envFile, 'utf8')).OPENROUTER_API_KEY
}

function evidence(experiment: string): Evidence {
  const found = readEvidence(experiment)
  if (found === undefined) {
    throw new Error(`no evidence for ${experiment}: run it first`)
  }
  expect(found.versions.ai).toMatch(/^\d+\.\d+\.\d+$/)
  expect(found.versions.provider).toMatch(/^\d+\.\d+\.\d+$/)
  return found
}

type Finding = Record<string, unknown>
const findings = (e: Evidence) => e.findings as Finding

describe('evidence', () => {
  it('no secret in any saved file', () => {
    const key = apiKey()
    for (const file of savedFiles()) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(/sk-or-[A-Za-z0-9-]{8,}/)
      if (key) expect(text.includes(key), file).toBe(false)
    }
  })

  it('AC2: tool-call: every run has parseable arguments or a recorded parse error, and reports issue 574', () => {
    const f = findings(evidence('tool-call'))
    const runs = f.runs as {
      toolCalled: boolean
      parseOk?: boolean
      itemMatches?: boolean
    }[]
    const called = runs.filter(run => run.toolCalled)
    expect(called.length).toBeGreaterThanOrEqual(10)
    for (const run of called) expect(typeof run.parseOk).toBe('boolean')
    expect(f.issue574).toMatch(/^(reproduced|not reproduced) \(\d+\/\d+\)$/)
    expect(called.some(run => run.itemMatches === true)).toBe(true)
  })

  it('AC2: parallel: one step holds two tool calls', () => {
    const f = findings(evidence('parallel'))
    expect(f.maxCallsInOneStep).toBeGreaterThanOrEqual(2)
  })

  it('AC2: ids: every model call has usage, cost and a generation id, and the lookup shows session_id and external_user', () => {
    const e = evidence('ids')
    const f = findings(e)
    const calls = f.calls as {
      generationId?: string
      cost?: number
      usage?: unknown
      lookup?: Finding
    }[]
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) {
      expect(call.generationId).toMatch(/^gen-/)
      expect(typeof call.cost).toBe('number')
      expect(call.usage).toBeDefined()
      expect(call.lookup?.session_id).toBe(e.settings.sessionId)
      expect(call.lookup?.external_user).toBe(e.settings.user)
    }
    expect(f.promptUnchanged).toBe(true)
  })

  it('AC2: abort: the aborted call has a generation id and the lookup shows it cancelled', () => {
    const f = findings(evidence('abort'))
    expect(f.generationId).toMatch(/^gen-/)
    expect((f.lookup as Finding | undefined)?.cancelled).toBe(true)
  })

  it('AC3: cache: call 2 reads the system prompt from cache; call 3 with a second marked block still reads it', () => {
    const f = findings(evidence('cache'))
    const calls = f.calls as { label: string; cachedTokens: number }[]
    const byLabel = (label: string) =>
      calls.filter(call => call.label === label).at(-1)
    const write = byLabel('write')
    const read = byLabel('read')
    const second = byLabel('second-block')
    expect(write).toBeDefined()
    expect(read?.cachedTokens).toBeGreaterThan(0)
    expect(second?.cachedTokens).toBeGreaterThanOrEqual(read?.cachedTokens ?? 1)
  })

  it("AC4: thinking: two-step loop at effort low, reasoning sent back in step 2, and the SDK reasoning option's effect recorded", () => {
    const f = findings(evidence('thinking'))
    const viaProvider = f.viaProvider as Finding
    const viaSdk = f.viaSdkOption as Finding
    expect(f.effortSetVia).toBe('provider settings')
    expect(viaProvider.steps).toBeGreaterThanOrEqual(2)
    expect(viaProvider.step1ReasoningTokens).toBeGreaterThan(0)
    expect(viaProvider.step2SendsReasoningBack).toBe(true)
    expect(typeof viaSdk.reasoningInRequestBody).toBe('boolean')
  })

  it('AC6: failures: tool error and cut stream each have saved stream parts, UI chunks and the final UIMessage', () => {
    const f = findings(evidence('failures'))
    for (const name of ['toolError', 'cutToolArguments', 'cutText']) {
      const scenario = f[name] as Finding | undefined
      expect(scenario, name).toBeDefined()
      expect((scenario?.streamParts as unknown[]).length, name).toBeGreaterThan(
        0,
      )
      expect((scenario?.uiChunks as unknown[]).length, name).toBeGreaterThan(0)
      expect((scenario?.messages as unknown[]).length, name).toBeGreaterThan(0)
    }
    expect(f.issue558).toMatch(/^(reproduced|not reproduced)/)
  })

  it('AC5: concurrency: at least 5 calls in one step and at most 4 overlap with toolCallConcurrency 4', () => {
    const f = findings(evidence('concurrency'))
    expect(f.callsInStep).toBeGreaterThanOrEqual(5)
    expect(f.maxOverlap).toBe(4)
  })

  it('AC5: model output: the UI stream holds the full value and the next request holds the smaller one', () => {
    const f = findings(evidence('model-output'))
    expect(f.uiOutputHasFull).toBe(true)
    expect(f.modelSawSmaller).toBe(true)
  })
})

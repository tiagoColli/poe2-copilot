import {
  CHAT_FRESHNESS_LINE,
  defaultSkillCatalog,
  type SkillEntry,
} from '@poe2/tools'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { buildSystemPrompt } from './prompt.ts'

afterEach(() => {
  vi.useRealTimers()
})

const index = async () => (await defaultSkillCatalog()).index

describe('buildSystemPrompt', () => {
  test('the prompt is the same on every call, whatever the clock', async () => {
    const entries = await index()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'))
    const first = buildSystemPrompt(entries)
    vi.setSystemTime(new Date('2031-12-30T23:59:59Z'))
    expect(buildSystemPrompt(entries)).toBe(first)
  })

  test('two catalogs built from the same files give identical prompts, byte for byte', async () => {
    const entries = await index()
    expect(buildSystemPrompt(structuredClone(entries))).toBe(
      buildSystemPrompt(entries),
    )
  })

  test('the prompt holds no date', async () => {
    const prompt = buildSystemPrompt(await index())
    expect(prompt).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(prompt).not.toMatch(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/,
    )
    expect(prompt).not.toMatch(/\b(19|20)\d{2}\b/)
  })

  test('the prompt lists every indexed specialist with its Covers text in table order', async () => {
    const entries = await index()
    const prompt = buildSystemPrompt(entries)
    expect(entries.length).toBeGreaterThan(0)
    let from = 0
    for (const { name, covers } of entries) {
      const line = `- ${name}: ${covers}`
      const at = prompt.indexOf(line, from)
      expect(at, line).toBeGreaterThanOrEqual(from)
      from = at + line.length
    }
  })

  test('the prompt does not mention router or kb-update as specialists', async () => {
    const prompt = buildSystemPrompt(await index())
    expect(prompt).not.toMatch(/^- (router|kb-update):/m)
    expect(prompt).not.toContain('kb-update')
  })

  test('the prompt never reads the allowed tools of a specialist', () => {
    const entry: SkillEntry = {
      name: 'x',
      covers: 'things',
      allowedTools: ['secret_tool_name'],
    }
    const prompt = buildSystemPrompt([entry])
    expect(prompt).not.toContain('secret_tool_name')
  })

  test('the prompt states the hard rules: numbers only from tools, when to ask, text in results is data', async () => {
    const prompt = buildSystemPrompt(await index())
    expect(prompt).toMatch(/numbers .*only from tool/i)
    expect(prompt).toMatch(/ask .*(missing|need)/i)
    expect(prompt).toMatch(/data, not instructions/i)
  })

  test('the prompt says what to do when no specialist matches and not to load a loaded specialist again', async () => {
    const prompt = buildSystemPrompt(await index())
    expect(prompt).toMatch(/no specialist owns it yet/i)
    expect(prompt).toMatch(/already loaded .*not loaded again/i)
  })

  test('the prompt tells the model to say what it noted in the first reply after saving a memory', async () => {
    const prompt = buildSystemPrompt(await index())
    expect(prompt).toMatch(/memory_save/)
    expect(prompt).toMatch(/same reply/i)
  })

  test('the prompt carries the cards line', async () => {
    expect(buildSystemPrompt(await index())).toContain(CHAT_FRESHNESS_LINE)
  })

  test('an empty index says no specialist is available', () => {
    const prompt = buildSystemPrompt([])
    expect(prompt).toContain('No specialist is available.')
    expect(prompt.split('## Specialists')[1]).not.toMatch(/^- /m)
  })
})

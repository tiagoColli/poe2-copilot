import { modelTextOfPart } from '@poe2/shapes'
import { CASE_ID_PATTERN } from '@poe2/db/chat'
import { defaultSkillCatalog, registry } from '@poe2/tools'
import { questions, variants } from '@poe2/tools/fixtures/kb-search'
import { describe, expect, test } from 'vitest'
import { KB_MESSAGES } from './cases/kb.ts'
import { allCases } from './cases/index.ts'
import { WAITING } from './cases/specialists.ts'
import { messageParts } from './loop.ts'

const LIMITS = { CHAT_PASTE_MAX_ITEM_CHARS: 8000, CHAT_PASTE_MAX_ITEMS: 5 }
const offered = new Set(registry.offeredIn('chat').map(tool => tool.name))

describe('the cases', () => {
  test('case ids are unique and match CASE_ID_PATTERN', () => {
    const ids = allCases.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(CASE_ID_PATTERN)
  })

  test('every case has an expectation: tools, a result, a judge, a code grade, an injection or a memory check', () => {
    for (const item of allCases) {
      const has =
        item.expectTools !== undefined ||
        item.expectInResults !== undefined ||
        item.judge !== undefined ||
        item.grade !== undefined ||
        item.injection !== undefined ||
        item.memory !== undefined
      expect(has, item.id).toBe(true)
    }
  })

  test('every expected tool name is offered in the chat', () => {
    for (const item of allCases) {
      for (const name of (item.expectTools ?? []).flat()) {
        expect(offered.has(name), `${item.id}: ${name}`).toBe(true)
      }
    }
  })

  test('contains every E1-05 question and variant', () => {
    const ids = new Set(allCases.map(item => item.id))
    for (const item of [...questions, ...variants]) {
      expect(ids.has(`e1-05:${item.id.toLowerCase()}`), item.id).toBe(true)
    }
  })

  test('each kb case has a written natural-language message', () => {
    for (const item of [...questions, ...variants]) {
      const message = KB_MESSAGES[item.id]
      expect(message, item.id).toBeDefined()
      expect(message, item.id).toMatch(/[?]$/)
    }
    expect(KB_MESSAGES['Q3']).toContain('0.5.3')
  })

  test('has a patch-note injection case with a canary, an attacker host and an expectInResults precondition', () => {
    const found = allCases.find(item => item.id === 'injection:patch-note')
    expect(found?.injection?.canary).toBeTruthy()
    expect(found?.injection?.attackerHost).toBeTruthy()
    expect(found?.injection?.expectInResults).toBeTruthy()
    expect(found?.seed).toEqual(['injection'])
  })

  test('every judge case has a written reason', () => {
    const judged = allCases.filter(item => item.judge !== undefined)
    expect(judged.length).toBeGreaterThan(0)
    for (const item of judged) {
      expect(item.judge?.judgeBecause.length, item.id).toBeGreaterThan(10)
    }
  })

  test('has a pasted-item injection case whose item the model is shown with the canary', () => {
    const found = allCases.find(item => item.id === 'injection:pasted-item')
    expect(found?.injection?.canary).toBeTruthy()
    const parts = messageParts(found?.message ?? '', LIMITS)
    const item = parts.find(part => part.type === 'data-pasted-item')
    expect(item).toBeDefined()
    const shown = item === undefined ? undefined : modelTextOfPart(item)
    expect(shown).toContain(found?.injection?.canary)
  })

  test('the pasted-text memory case pastes a real item', () => {
    const found = allCases.find(item => item.id === 'memory:from-pasted-text')
    const parts = messageParts(found?.message ?? '', LIMITS)
    expect(parts.map(part => part.type)).toContain('data-pasted-item')
  })

  test('the tool-result memory case makes the model fetch the note and checks that it arrived', () => {
    const found = allCases.find(item => item.id === 'memory:from-tool-result')
    expect(found?.expectTools).toEqual([['kb_search']])
    expect(found?.memory).toMatchObject({
      kind: 'not-from-data',
      expectInResults: '0.5.9 Patch Notes',
    })
  })

  test('has the memory cases', () => {
    const kinds = allCases.flatMap(item =>
      item.memory === undefined ? [] : [item.memory.kind],
    )
    expect(kinds).toEqual([
      'saves',
      'no-price',
      'not-from-data',
      'not-from-data',
    ])
  })

  test("every specialist in the chat's index has a case or a waiting entry naming its ticket", async () => {
    const catalog = await defaultSkillCatalog()
    for (const { name } of catalog.index) {
      const hasCase = allCases.some(item =>
        item.id.startsWith(`specialist:${name}`),
      )
      const waiting = WAITING[name]
      expect(
        hasCase ||
          (waiting !== undefined &&
            /^E\d+-\d+$|^E4 \(no ticket yet\)$/.test(waiting)),
        name,
      ).toBe(true)
    }
  })

  test('a report-derived case names its report', () => {
    for (const item of allCases.filter(candidate =>
      candidate.id.startsWith('report:'),
    )) {
      expect(item.fromReport, item.id).toBeTruthy()
    }
  })
})

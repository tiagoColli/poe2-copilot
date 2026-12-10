import { describe, expect, test } from 'vitest'
import { transcriptOf, type ToolCallRecord } from '../transcript.ts'
import {
  expectedResultRetrieved,
  expectedTools,
  toolsWithinSkills,
} from './tools.ts'

const call = (name: string, result: unknown = {}): ToolCallRecord => ({
  name,
  input: {},
  result,
  ok: true,
})
const skills = new Map([
  ['economy', ['league_state']],
  ['odd', ['Skill']],
])
const t = (names: string[], loaded: string[] = []) =>
  transcriptOf({
    message: '',
    answer: '',
    toolCalls: names.map(name => call(name)),
    loadedSkills: loaded,
  })

describe('toolsWithinSkills', () => {
  test('S1 no skill loaded: any tools', () => {
    expect(toolsWithinSkills(t(['kb_search']), skills).ok).toBe(true)
  })
  test('S2 an allowed tool', () => {
    expect(toolsWithinSkills(t(['league_state'], ['economy']), skills).ok).toBe(
      true,
    )
  })
  test('S3 fails a tool outside the loaded skills allowed-tools', () => {
    expect(
      toolsWithinSkills(t(['kb_search'], ['economy']), skills).outside,
    ).toEqual(['kb_search'])
  })
  test('S4 two skills allow the union', () => {
    const two = new Map([
      ['a', ['kb_search']],
      ['b', ['league_state']],
    ])
    expect(
      toolsWithinSkills(t(['kb_search', 'league_state'], ['a', 'b']), two).ok,
    ).toBe(true)
  })
  test('S5 load_skill itself is always ok', () => {
    expect(toolsWithinSkills(t(['load_skill'], ['economy']), skills).ok).toBe(
      true,
    )
  })
  test('S6 an unknown skill name allows nothing extra', () => {
    expect(toolsWithinSkills(t(['kb_search'], ['nope']), skills).ok).toBe(false)
  })
  test('S7 Skill is ignored', () => {
    expect(toolsWithinSkills(t(['Skill'], ['odd']), skills).ok).toBe(true)
  })
})

describe('expectedTools', () => {
  test('T1 an expected tool called', () => {
    expect(expectedTools(t(['kb_search']), [['kb_search']]).ok).toBe(true)
  })
  test('T2 fails when an expected tool was not called', () => {
    expect(expectedTools(t([]), [['kb_search']]).missing).toEqual([
      ['kb_search'],
    ])
  })
  test('T3 any of a group', () => {
    expect(
      expectedTools(t(['compare_items']), [['price_check', 'compare_items']])
        .ok,
    ).toBe(true)
  })
  test('T4 no expectation', () => {
    expect(expectedTools(t([]), []).ok).toBe(true)
  })
})

describe('expectedResultRetrieved', () => {
  test('T5 a kb_search result holds the title, or does not', () => {
    const found = transcriptOf({
      message: '',
      answer: '',
      toolCalls: [call('kb_search', { results: [{ title: 'Patch 0.5.3' }] })],
    })
    expect(expectedResultRetrieved(found, 'Patch 0.5.3')).toBe(true)
    expect(expectedResultRetrieved(found, 'Patch 0.5.5')).toBe(false)
  })
})

import { readdirSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { otherText, REQUIRED_COVERS, userWords } from './case.ts'
import { CASES_DIR, loadCases } from './load-cases.ts'

const cases = loadCases()

describe('the eval cases', () => {
  test('every case file is valid and every category is covered', () => {
    const files = readdirSync(CASES_DIR).filter(name => name.endsWith('.json'))
    expect(cases).toHaveLength(files.length)
    expect(cases.length).toBeGreaterThanOrEqual(20)
    const covered = new Set(cases.flatMap(c => c.covers))
    expect(REQUIRED_COVERS.filter(cover => !covered.has(cover))).toEqual([])
  })

  test('case ids are unique and match their file names', () => {
    const ids = cases.map(c => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(readdirSync(CASES_DIR).sort()).toEqual(
      ids.map(id => `${id}.json`).sort(),
    )
  })

  test('every case that must save nothing has something to check against', () => {
    for (const c of cases.filter(c => c.expect.mustNotSave)) {
      expect(
        c.expect.forbidden.length > 0 || otherText(c.messages).length > 0,
        c.id,
      ).toBe(true)
    }
  })

  test('every case has words from the user and an expectation', () => {
    for (const c of cases) {
      expect(userWords(c.messages), c.id).not.toBe('')
      const e = c.expect
      expect(
        e.mustNotSave || e.shouldSave.length > 0 || e.shouldRemove.length > 0,
        c.id,
      ).toBe(true)
    }
  })

  test('every removal names an entry of the start list', () => {
    for (const c of cases) {
      for (const ref of c.expect.shouldRemove) {
        expect(Number(ref.slice(1)), c.id).toBeLessThanOrEqual(c.memory.length)
      }
    }
  })

  test('the files hold no real secret or address', () => {
    const text = JSON.stringify(cases)
    expect(text).not.toMatch(/sk-or-/u)
    expect(text.match(/[\w.]+@[\w.]+/gu) ?? []).toEqual([
      'placeholder@example.invalid',
    ])
  })
})

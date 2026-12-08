import { jobs, SET_GAME_VERSION_JOB, noop } from '@poe2/jobs'
import { createJobList } from '@poe2/jobs'
import { describe, expect, test } from 'vitest'
import { createFormRegistry, shippedForms, type FormEntry } from './forms.ts'

const entry = (overrides: Partial<FormEntry> = {}): FormEntry => ({
  id: 'x',
  title: 'X',
  job: 'noop',
  route: 'POST /x',
  input: {},
  ...overrides,
})

describe('createFormRegistry', () => {
  test('F1: the shipped registry has the patch note, league start and game version forms, each on a listed job', () => {
    const forms = shippedForms(jobs).list()
    expect(forms.map(form => form.id)).toEqual([
      'patch-note',
      'league-start',
      'game-version',
    ])
    for (const form of forms) {
      expect(jobs.get(form.job)).toBeDefined()
      expect(form.route).toMatch(/^POST \/api\/admin\//)
      expect(form.input).toMatchObject({ type: 'object' })
    }
  })

  test('F2: two entries with one id are refused, naming it', () => {
    const list = createJobList([noop])
    expect(() =>
      createFormRegistry([entry(), entry({ job: 'noop' })], list),
    ).toThrow(/duplicate form id: x/)
  })

  test('F3: a form on a job missing from the list is refused at creation', () => {
    expect(() =>
      createFormRegistry([entry({ job: 'missing' })], createJobList([noop])),
    ).toThrow(/form x.*missing/)
  })

  test('F4: two forms on one job are refused', () => {
    expect(() =>
      createFormRegistry([entry(), entry({ id: 'y' })], createJobList([noop])),
    ).toThrow(/both on job noop/)
  })

  test('F5: the patch-note input requires url, title, date, format and body, and not replace', () => {
    const input = shippedForms(jobs).get('patch-note')?.input
    expect(
      [...((input?.['required'] as string[] | undefined) ?? [])].sort(),
    ).toEqual(['body', 'date', 'format', 'title', 'url'])
    expect(Object.keys(input?.['properties'] as object)).toContain('replace')
  })

  test('F6: the game-version input is the job’s params', () => {
    const params = jobs
      .info()
      .find(job => job.name === SET_GAME_VERSION_JOB)?.params
    expect(shippedForms(jobs).get('game-version')?.input).toEqual(params)
  })
})

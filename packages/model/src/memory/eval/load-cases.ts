import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { caseSchema, type EvalCase } from './case.ts'

export const CASES_DIR = join(import.meta.dirname, 'cases')

/** Every case file in the folder, parsed; a bad file throws with its name. */
export function loadCases(dir: string = CASES_DIR): EvalCase[] {
  return readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => {
      const parsed = caseSchema.safeParse(
        JSON.parse(readFileSync(join(dir, name), 'utf8')),
      )
      if (!parsed.success) {
        throw new Error(
          `${name}: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
        )
      }
      return parsed.data
    })
}

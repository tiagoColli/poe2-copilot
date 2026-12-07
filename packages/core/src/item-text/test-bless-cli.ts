import { writeFileSync } from 'node:fs'
import { parseItemText } from './parse.ts'
import {
  listFixtures,
  readExpected,
  type ExpectedFile,
} from './test-fixtures.ts'

const names = new Set(process.argv.slice(2))
const fixtures = listFixtures()
const unknown = [...names].filter(
  name => !fixtures.some(fixture => fixture.name === name),
)
if (unknown.length > 0) {
  console.error(`unknown fixtures: ${unknown.join(', ')}`)
  process.exitCode = 1
} else {
  for (const fixture of fixtures) {
    const existing = readExpected(fixture)
    if (existing !== undefined && !names.has(fixture.name)) continue
    const options = existing?.options ?? {}
    const expected: ExpectedFile = {
      ...(existing?.options === undefined ? {} : { options }),
      result: parseItemText(fixture.text, options),
    }
    writeFileSync(
      fixture.expectedPath,
      `${JSON.stringify(expected, null, 2)}\n`,
    )
    console.log(`blessed ${fixture.name}`)
  }
}

import { listFixtures } from '../item-text/test-fixtures.ts'
import { parseItemText } from '../item-text/parse.ts'
import type { ParsedItem } from '../item-text/types.ts'

const fixtures = listFixtures()

export function fixtureItem(name: string): ParsedItem {
  const fixture = fixtures.find(candidate => candidate.name === name)
  if (fixture === undefined) throw new Error(`unknown fixture: ${name}`)
  const result = parseItemText(fixture.text)
  if (!result.ok) throw new Error(`fixture ${name} did not parse`)
  return result.item
}

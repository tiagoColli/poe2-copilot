import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ItemTextFormat,
  ParseItemTextOptions,
  ParseItemTextResult,
} from './types.ts'

export const FIXTURES_DIR = join(import.meta.dirname, 'fixtures')

const LABEL_PREFIX = '## '
const FIXTURE_FILE = /^(.+)\.(plain|advanced|either)\.txt$/

export interface ExpectedFile {
  readonly options?: ParseItemTextOptions
  readonly result: ParseItemTextResult
}

export interface Fixture {
  readonly name: string
  readonly source: string
  readonly item: string
  readonly format: ItemTextFormat
  readonly textPath: string
  readonly expectedPath: string
  readonly label: string | undefined
  readonly text: string
}

export function readFixtureText(raw: string): {
  readonly label: string | undefined
  readonly text: string
} {
  const lines = raw.split('\n')
  const labels: string[] = []
  while (lines[0]?.startsWith(LABEL_PREFIX) === true) {
    labels.push((lines.shift() ?? '').slice(LABEL_PREFIX.length))
  }
  return { label: labels[0], text: lines.join('\n') }
}

export function listFixtures(dir: string = FIXTURES_DIR): Fixture[] {
  const fixtures: Fixture[] = []
  const sources = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
  for (const source of sources) {
    for (const file of readdirSync(join(dir, source)).sort()) {
      const match = FIXTURE_FILE.exec(file)
      const item = match?.[1]
      const format = match?.[2] as ItemTextFormat | undefined
      if (item === undefined || format === undefined) continue
      const textPath = join(dir, source, file)
      const { label, text } = readFixtureText(readFileSync(textPath, 'utf8'))
      fixtures.push({
        name: `${source}/${item}.${format}`,
        source,
        item,
        format,
        textPath,
        expectedPath: join(dir, source, `${item}.${format}.expected.json`),
        label,
        text,
      })
    }
  }
  return fixtures
}

export function readExpected(fixture: Fixture): ExpectedFile | undefined {
  if (!existsSync(fixture.expectedPath)) return undefined
  return JSON.parse(readFileSync(fixture.expectedPath, 'utf8')) as ExpectedFile
}

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fixturePath } from './fixtures.ts'

const CLIENT_FILES = ['trade2.ts', 'trade2-listing.ts', 'trade2-listings.ts']

function recordedLeagueIds(): string[] {
  const [entry] = JSON.parse(
    readFileSync(fixturePath('trade2/leagues.json'), 'utf8'),
  ) as { snapshot: { responses: { body: string }[] } }[]
  const body = entry?.snapshot.responses[0]?.body
  if (body === undefined) throw new Error('trade2/leagues.json has no body')
  const leagues = JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as {
    result: { id: string }[]
  }
  return leagues.result.map(league => league.id)
}

test('no trade2 client file gives a league a string literal', () => {
  const literal = /league\w*\s*[:=]\s*['"`]/i
  for (const file of CLIENT_FILES) {
    const text = readFileSync(join(import.meta.dirname, file), 'utf8')
    expect(text, file).not.toMatch(literal)
  }
})

test('no trade2 client file holds a recorded league id', () => {
  const ids = recordedLeagueIds()
  expect(ids.length).toBeGreaterThan(0)
  for (const file of CLIENT_FILES) {
    const text = readFileSync(join(import.meta.dirname, file), 'utf8')
    for (const id of ids) {
      for (const quote of ["'", '"', '`']) {
        expect(text).not.toContain(`${quote}${id}${quote}`)
      }
    }
  }
})

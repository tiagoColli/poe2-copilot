import { expect, test, vi } from 'vitest'
import { runSetLeagueStart } from './league-command.ts'

const url = 'postgres://poe2:pw-league-77@db.example.test:5432/poe2'

vi.mock('./leagues.ts', () => ({
  setLeagueStart: () =>
    Promise.reject(
      new Error(`cannot reach ${url}`, { cause: new Error(`refused: ${url}`) }),
    ),
}))

test('an error that holds the database URL reaches stderr without it', async () => {
  const errors: string[] = []
  const code = await runSetLeagueStart({
    argv: ['Forbidden Rites', '2026-09-04'],
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: url },
    root: undefined,
    stderr: message => errors.push(message),
  })
  expect(code).toBe(1)
  expect(errors).toEqual(['cannot reach [REDACTED]\nrefused: [REDACTED]'])
})

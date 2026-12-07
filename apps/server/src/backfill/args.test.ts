import { describe, expect, test } from 'vitest'
import { checkLocalDatabase, parseBackfillArgs } from './args.ts'

describe('parseBackfillArgs', () => {
  test('no arguments is an error', () => {
    expect(parseBackfillArgs([])).toEqual({
      ok: false,
      error: 'name at least one league',
    })
  })

  test('keeps four leagues per source, HC included', () => {
    const leagues = [
      'Forbidden Rites',
      'Runes of Aldur',
      'HC Forbidden Rites',
      'HC Runes of Aldur',
    ]
    const argv = leagues.flatMap(league => [
      '--ninja',
      league,
      '--scout',
      league,
    ])
    expect(parseBackfillArgs(argv)).toEqual({
      ok: true,
      ninja: leagues,
      scout: leagues,
    })
  })

  test('the same league twice is kept once', () => {
    expect(
      parseBackfillArgs(['--ninja', 'X', '--ninja', 'X', '--scout', 'X']),
    ).toEqual({ ok: true, ninja: ['X'], scout: ['X'] })
  })

  test('one source alone is valid', () => {
    expect(parseBackfillArgs(['--scout', 'X'])).toEqual({
      ok: true,
      ninja: [],
      scout: ['X'],
    })
  })

  test.each([
    ['an unknown flag', ['--ninja', 'X', '--poe2db', 'Y']],
    ['--ninja with no value', ['--ninja']],
    ['an empty league', ['--ninja', '']],
    ['a blank league', ['--scout', '  ']],
    ['a positional argument', ['--ninja', 'X', 'Runes of Aldur']],
  ])('%s is an error', (_name, argv) => {
    expect(parseBackfillArgs(argv).ok).toBe(false)
  })
})

describe('checkLocalDatabase', () => {
  test('a missing DATABASE_URL is refused', () => {
    expect(checkLocalDatabase(undefined)).toEqual({
      ok: false,
      error: 'DATABASE_URL is not set',
    })
  })

  test.each([
    'postgres://u:p@localhost:5432/poe2_dev',
    'postgres://u:p@127.0.0.1:5432/poe2_dev',
    'postgres://u:p@[::1]:5432/poe2_dev',
  ])('%s is local', url => {
    expect(checkLocalDatabase(url)).toEqual({ ok: true })
  })

  test.each([
    ['a Fly host', 'postgres://poe2:s3cret-pw@poe2-db.flycast:5432/poe2'],
    ['a look-alike host', 'postgres://poe2:s3cret-pw@localhost.evil.com/poe2'],
    ['not a URL', 's3cret-pw not a url'],
    ['a socket path', 'postgres:///poe2_dev?host=/tmp&password=s3cret-pw'],
    [
      'a host query over a local host',
      'postgres://u:s3cret-pw@localhost/poe2?host=evil.example',
    ],
    [
      'a hostaddr query over a local host',
      'postgres://u:s3cret-pw@127.0.0.1/poe2?hostaddr=10.0.0.9&x=evil',
    ],
    [
      'a port query over a local host',
      'postgres://u:s3cret-pw@localhost/poe2?port=16380&x=evil',
    ],
    [
      'the shared database proxy port',
      'postgres://u:s3cret-pw@localhost:16380/poe2',
    ],
  ])('%s is refused without echoing it', (_name, url) => {
    const result = checkLocalDatabase(url)
    expect(result.ok).toBe(false)
    const text = JSON.stringify(result)
    expect(text).not.toContain('s3cret-pw')
    expect(text).not.toContain('flycast')
    expect(text).not.toContain('evil')
  })
})

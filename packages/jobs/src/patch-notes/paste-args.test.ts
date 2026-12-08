import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  MAX_PASTE_BYTES,
  parsePasteArgs,
  PasteArgsError,
} from './paste-args.ts'

const URL_OK = 'https://www.pathofexile.com/forum/view-thread/4016665'
const NOW = new Date('2026-12-12T00:00:00Z')

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poe2-paste-'))
  await writeFile(join(dir, 'note.html'), '<h3>x</h3>')
  await writeFile(join(dir, 'NOTE.HTML'), '<h3>x</h3>')
  await writeFile(join(dir, 'note.md'), '### x')
  await writeFile(join(dir, 'note.txt'), 'x')
  await writeFile(join(dir, 'empty.html'), '')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function argv(
  overrides: Record<string, string | null> = {},
  extra: string[] = [],
) {
  const flags: Record<string, string | null> = {
    url: URL_OK,
    title: '0.5.5h Patch Notes',
    date: '2026-11-17T15:23:33-08:00',
    file: 'note.html',
    ...overrides,
  }
  return [
    ...Object.entries(flags).flatMap(([name, value]) =>
      value === null ? [] : [`--${name}`, value],
    ),
    ...extra,
  ]
}

async function refusal(args: string[]): Promise<string> {
  const error = await parsePasteArgs(args, { cwd: dir, now: NOW }).then(
    () => undefined,
    (caught: unknown) => caught,
  )
  if (!(error instanceof PasteArgsError)) {
    throw new Error(`expected a PasteArgsError, got ${String(error)}`)
  }
  return error.message
}

describe('parsePasteArgs', () => {
  test('A1: valid flags give the thread, title, label, date, file and format', async () => {
    expect(await parsePasteArgs(argv(), { cwd: dir, now: NOW })).toEqual({
      threadId: 4016665,
      host: 'www.pathofexile.com',
      title: '0.5.5h Patch Notes',
      label: '0.5.5h',
      date: new Date('2026-11-17T23:23:33Z'),
      dateOnly: false,
      file: join(dir, 'note.html'),
      format: 'html',
      bytes: Buffer.from('<h3>x</h3>'),
      replace: false,
    })
  })

  test('a view-post URL is refused with a request for the thread URL', async () => {
    expect(
      await refusal(
        argv({ url: 'https://www.pathofexile.com/forum/view-post/26893395' }),
      ),
    ).toBe(
      '--url must be the thread URL (…/forum/view-thread/<id>), not a post URL',
    )
  })

  test('A3: another host is refused', async () => {
    expect(
      await refusal(argv({ url: 'https://example.com/forum/view-thread/1' })),
    ).toMatch(/^--url must be on .*, not example\.com$/)
  })

  test('A4: http is refused', async () => {
    expect(
      await refusal(
        argv({ url: 'http://www.pathofexile.com/forum/view-thread/1' }),
      ),
    ).toBe('--url must start with https://')
  })

  test('A5: a thread page URL is refused', async () => {
    expect(await refusal(argv({ url: `${URL_OK}/page/2` }))).toMatch(
      /^--url must be a thread URL/,
    )
  })

  test('A6: a trailing slash is accepted', async () => {
    const args = await parsePasteArgs(argv({ url: `${URL_OK}/` }), {
      cwd: dir,
      now: NOW,
    })
    expect(args.threadId).toBe(4016665)
  })

  test('pathofexile2.com is accepted', async () => {
    const args = await parsePasteArgs(
      argv({ url: 'https://pathofexile2.com/forum/view-thread/7' }),
      { cwd: dir, now: NOW },
    )
    expect(args).toMatchObject({ threadId: 7, host: 'pathofexile2.com' })
  })

  test('A7: a title that is not a patch note is refused', async () => {
    expect(await refusal(argv({ title: 'Server Maintenance' }))).toBe(
      '--title is not a PoE2 patch-note title: Server Maintenance',
    )
  })

  test('A8: a date-only --date is 00:00 UTC and date-only', async () => {
    const args = await parsePasteArgs(argv({ date: '2026-12-11' }), {
      cwd: dir,
      now: NOW,
    })
    expect(args.date.toISOString()).toBe('2026-12-11T00:00:00.000Z')
    expect(args.dateOnly).toBe(true)
  })

  test('A9: a time with an offset is converted to UTC', async () => {
    const args = await parsePasteArgs(
      argv({ date: '2026-12-11T19:00:00-08:00' }),
      { cwd: dir, now: NOW },
    )
    expect(args.date.toISOString()).toBe('2026-12-12T03:00:00.000Z')
    expect(args.dateOnly).toBe(false)
  })

  test.each(['12/11/2026', '2026-12-11T19:00:00', '2026-02-30', 'soon'])(
    'A10: --date %s is refused',
    async date => {
      expect(await refusal(argv({ date }))).toMatch(/^--date must be/)
    },
  )

  test.each([
    ['before PoE2 early access', '2024-11-30', 'refused'],
    ['the first early-access day', '2024-12-01', 'accepted'],
    ['a day after now', '2026-12-13T00:00:00Z', 'accepted'],
    ['more than a day after now', '2026-12-13T00:00:01Z', 'refused'],
  ])('A19: a --date %s (%s) is %s', async (_name, date, outcome) => {
    if (outcome === 'refused') {
      expect(await refusal(argv({ date }))).toBe(
        `--date must be between 2024-12-01 and a day from now, not ${date}`,
      )
    } else {
      await expect(
        parsePasteArgs(argv({ date }), { cwd: dir, now: NOW }),
      ).resolves.toMatchObject({ format: 'html' })
    }
  })

  test('A11: a .txt file is refused', async () => {
    expect(await refusal(argv({ file: 'note.txt' }))).toBe(
      '--file must end in .html, .htm or .md',
    )
  })

  test('A12: an upper-case .HTML file is html', async () => {
    const args = await parsePasteArgs(argv({ file: 'NOTE.HTML' }), {
      cwd: dir,
      now: NOW,
    })
    expect(args.format).toBe('html')
  })

  test('A13: a .md file is markdown', async () => {
    const args = await parsePasteArgs(argv({ file: 'note.md' }), {
      cwd: dir,
      now: NOW,
    })
    expect(args.format).toBe('markdown')
  })

  test('A14: a missing file is refused', async () => {
    expect(await refusal(argv({ file: 'gone.html' }))).toBe(
      `--file not found: ${join(dir, 'gone.html')}`,
    )
  })

  test('P11: a bad URL is refused before a missing file is looked for', async () => {
    expect(
      await refusal(
        argv({
          url: 'http://www.pathofexile.com/forum/view-thread/1',
          file: 'gone.html',
        }),
      ),
    ).toBe('--url must start with https://')
  })

  test('A15: an empty file is refused', async () => {
    expect(await refusal(argv({ file: 'empty.html' }))).toMatch(
      /^--file is empty/,
    )
  })

  test('A20: a file of only whitespace is refused as empty', async () => {
    await writeFile(join(dir, 'blank.md'), ' \n\t\n')
    expect(await refusal(argv({ file: 'blank.md' }))).toBe(
      `--file is empty: ${join(dir, 'blank.md')}`,
    )
  })

  test('A21: a folder is refused as not a file', async () => {
    await mkdir(join(dir, 'folder.html'))
    expect(await refusal(argv({ file: 'folder.html' }))).toBe(
      `--file is not a file: ${join(dir, 'folder.html')}`,
    )
  })

  test('A22: a link to a file over 1 MB is refused', async () => {
    await writeFile(
      join(dir, 'big.bin'),
      Buffer.alloc(MAX_PASTE_BYTES + 1, 'a'),
    )
    await symlink(join(dir, 'big.bin'), join(dir, 'link.html'))
    expect(await refusal(argv({ file: 'link.html' }))).toMatch(
      /^--file is larger than/,
    )
  })

  test('A16: a file over 1 MB is refused', async () => {
    await writeFile(
      join(dir, 'big.html'),
      Buffer.alloc(MAX_PASTE_BYTES + 1, 'a'),
    )
    expect(await refusal(argv({ file: 'big.html' }))).toMatch(
      /^--file is larger than/,
    )
    await writeFile(join(dir, 'max.html'), Buffer.alloc(MAX_PASTE_BYTES, 'a'))
    await expect(
      parsePasteArgs(argv({ file: 'max.html' }), { cwd: dir, now: NOW }),
    ).resolves.toMatchObject({ format: 'html' })
  })

  test('A17: a relative --file is read from cwd', async () => {
    await mkdir(join(dir, 'notes'))
    await writeFile(join(dir, 'notes', 'x.md'), '### x')
    const args = await parsePasteArgs(argv({ file: 'notes/x.md' }), {
      cwd: dir,
      now: NOW,
    })
    expect(args.file).toBe(join(dir, 'notes', 'x.md'))
  })

  test('A18: an unknown flag is refused', async () => {
    expect(await refusal(argv({}, ['--force']))).toMatch(
      /^Unknown option '--force'/,
    )
  })

  test.each(['url', 'title', 'date', 'file'])(
    'A18: a missing --%s is refused',
    async flag => {
      expect(await refusal(argv({ [flag]: null }))).toBe(
        `--${flag} is required`,
      )
    },
  )

  test('--replace is read', async () => {
    const args = await parsePasteArgs(argv({}, ['--replace']), {
      cwd: dir,
      now: NOW,
    })
    expect(args.replace).toBe(true)
  })
})

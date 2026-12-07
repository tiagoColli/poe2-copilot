import { createLogger } from '@poe2/core'
import { capture } from '@poe2/core/testing'
import { DrizzleQueryError } from 'drizzle-orm'
import { describe, expect, test } from 'vitest'
import type { Db } from './client.ts'
import { MAX_TERMS, searchDocs, splitQuestion } from './search-docs.ts'

const word = (text: string) => ({ text, phrase: false })
const phrase = (text: string) => ({ text, phrase: true })

describe('splitQuestion', () => {
  test.each([
    [
      'ritual tribute changes',
      [word('ritual'), word('tribute'), word('changes')],
    ],
    ['"trial of chaos" nerf', [phrase('trial of chaos'), word('nerf')]],
    ['  breach   breach  Breach ', [word('breach')]],
    ['"unclosed breach', [word('unclosed'), word('breach')]],
    ['""', []],
    ['"  "', []],
    ['-breach', [word('-breach')]],
    [
      'a OR b | c & d',
      [
        word('a'),
        word('OR'),
        word('b'),
        word('|'),
        word('c'),
        word('&'),
        word('d'),
      ],
    ],
    [
      'Did breach get nerfed?',
      [word('Did'), word('breach'), word('get'), word('nerfed?')],
    ],
    ['breach\tnerf\nfast', [word('breach'), word('nerf'), word('fast')]],
    ['"a" "a"', [phrase('a')]],
    ['breach\u0000nerf\u0001x', [word('breach'), word('nerf'), word('x')]],
  ])('splits %j', (query, expected) => {
    expect(splitQuestion(query)).toEqual(expected)
  })

  test('a phrase and a word with the same text are two terms', () => {
    expect(splitQuestion('"a" a')).toEqual([phrase('a'), word('a')])
  })

  test('whitespace inside a phrase is collapsed', () => {
    expect(splitQuestion('"trial   of\tchaos"')).toEqual([
      phrase('trial of chaos'),
    ])
  })

  test(`keeps the first ${String(MAX_TERMS)} distinct terms`, () => {
    const many = Array.from(
      { length: MAX_TERMS + 5 },
      (_, i) => `w${String(i)}`,
    )
    expect(splitQuestion(`w0 ${many.join(' ')}`)).toEqual(
      many.slice(0, MAX_TERMS).map(word),
    )
  })
})

describe('searchDocs failure', () => {
  const question = 'secret question words'
  const failing = {
    select: () => ({ from: () => ({ orderBy: () => Promise.resolve([]) }) }),
    execute: () =>
      Promise.reject(
        new DrizzleQueryError(
          'select … plainto_tsquery($1)',
          [question],
          new Error('canceling statement due to statement timeout'),
        ),
      ),
  } as unknown as Db

  test('a failed search keeps the database reason and drops the question', async () => {
    const out = capture()
    const logger = createLogger(
      { level: 'error', nodeEnv: 'test', secrets: {} },
      out.stream,
    )
    const error: unknown = await searchDocs(failing, {
      query: question,
      limit: 5,
    }).catch((caught: unknown) => caught)
    logger.error({ err: error }, 'tool failed')
    expect(out.text()).toContain('canceling statement due to statement timeout')
    expect(out.text()).not.toContain('secret question')
    expect(out.text()).not.toContain('plainto_tsquery')
  })
})

import { describe, expect, test } from 'vitest'
import { parseItemText } from './parse.ts'
import { listFixtures } from './test-fixtures.ts'
import type { ParseItemTextResult } from './types.ts'

const SEED = 0x5eed_e301
const CASES = 2_000
const LONG_LINE = 100_000
const PARSE_BUDGET_MS = 5_000
const TEST_TIMEOUT_MS = 60_000
const SEPARATOR = '--------'

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Random = () => number

function pick<T>(random: Random, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)]
  if (item === undefined) throw new Error('pick from an empty list')
  return item
}

function shuffle<T>(random: Random, items: readonly T[]): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const a = copy[i] as T
    copy[i] = copy[j] as T
    copy[j] = a
  }
  return copy
}

function randomChar(random: Random): string {
  const ranges: readonly (readonly [number, number])[] = [
    [0x20, 0x7e],
    [0xa0, 0x2fff],
    [0x2014, 0x2014],
    [0xd800, 0xdfff],
    [0x1f300, 0x1faff],
    [0, 0x1f],
  ]
  const [low, high] = pick(random, ranges)
  return String.fromCodePoint(low + Math.floor(random() * (high - low + 1)))
}

function longLine(random: Random): string {
  const unit = pick(random, [
    '+1(2-3)',
    '{ ',
    'a: ',
    '1,000',
    '9.9',
    '(-',
    ' — Unscalable Value',
  ])
  return unit.repeat(Math.ceil(LONG_LINE / unit.length))
}

const mutations: readonly ((random: Random, text: string) => string)[] = [
  (random, text) => {
    const lines = text.split('\n')
    return lines.slice(0, Math.floor(random() * (lines.length + 1))).join('\n')
  },
  (random, text) =>
    shuffle(random, text.split(`\n${SEPARATOR}\n`)).join(`\n${SEPARATOR}\n`),
  (random, text) =>
    text
      .split('\n')
      .flatMap(line =>
        line !== SEPARATOR ? [line] : random() < 0.5 ? [] : [line, line],
      )
      .join('\n'),
  (random, text) => {
    const lines = text.split('\n')
    const i = Math.floor(random() * lines.length)
    lines.splice(i, 0, lines[i] ?? '')
    return lines.join('\n')
  },
  (random, text) =>
    text.replace(/\d/g, digit =>
      random() < 0.3 ? String(Math.floor(random() * 10)) : digit,
    ),
  (random, text) => {
    const at = Math.floor(random() * (text.length + 1))
    const noise = Array.from({ length: 1 + Math.floor(random() * 8) }, () =>
      randomChar(random),
    ).join('')
    return text.slice(0, at) + noise + text.slice(at)
  },
  (random, text) => {
    const lines = text.split('\n')
    lines.splice(Math.floor(random() * (lines.length + 1)), 0, longLine(random))
    return lines.join('\n')
  },
]

function mutate(random: Random, text: string): string {
  let result = text
  const rounds = 1 + Math.floor(random() * 3)
  for (let i = 0; i < rounds; i++)
    result = pick(random, mutations)(random, result)
  return result
}

function acceptable(result: ParseItemTextResult): boolean {
  return result.ok || result.error.code === 'not-an-item'
}

describe('robustness', () => {
  test(
    '2,000 mutated fixtures never throw and never return internal',
    () => {
      const texts = listFixtures().map(fixture => fixture.text)
      expect(texts.length).toBeGreaterThan(0)
      const random = mulberry32(SEED)
      let parseMs = 0
      for (let index = 0; index < CASES; index++) {
        const input = mutate(random, pick(random, texts))
        const where = `seed ${String(SEED)}, case ${String(index)}`
        let result: ParseItemTextResult
        try {
          const started = performance.now()
          result = parseItemText(input)
          parseMs += performance.now() - started
        } catch (error) {
          throw new Error(`threw at ${where}`, { cause: error })
        }
        if (!acceptable(result)) {
          throw new Error(`internal at ${where}: ${JSON.stringify(result)}`)
        }
        expect(JSON.parse(JSON.stringify(result)), where).toEqual(result)
      }
      expect(parseMs).toBeLessThan(PARSE_BUDGET_MS)
    },
    TEST_TIMEOUT_MS,
  )
})

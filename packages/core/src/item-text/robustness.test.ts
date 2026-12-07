import { describe, expect, test } from 'vitest'
import { normalizeLines } from './normalize.ts'
import { parseItemTextTraced } from './parse.ts'
import { listFixtures } from './test-fixtures.ts'
import type { ParseItemTextOptions, ParseItemTextResult } from './types.ts'

const SEED = 0x5eed_e301
const CASES = 2_000
const LONG_LINE = 100_000
const PARSE_BUDGET_MS = 5_000
const TEST_TIMEOUT_MS = 60_000
const SEPARATOR = '--------'
const OBJECT_MEMBERS = [
  'constructor',
  'toString',
  '__proto__',
  'hasOwnProperty',
  'valueOf',
]
const BASE_TYPES: ParseItemTextOptions = {
  baseTypes: ['Ring', 'Sapphire Ring', 'Temple Maul', 'constructor', ''],
}
const LONG_LINE_UNITS = [
  '+1(2-3)',
  '{ ',
  'a: ',
  '1,000',
  '9.9',
  '(-',
  ' — Unscalable Value',
  ' ',
  '\t',
]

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
  const unit = pick(random, LONG_LINE_UNITS)
  const line = unit.repeat(Math.ceil(LONG_LINE / unit.length))
  return unit.trim() === '' ? `x${line}x` : line
}

function objectMemberLine(random: Random): string {
  const member = pick(random, OBJECT_MEMBERS)
  return random() < 0.5 ? member : `Rarity: ${member}`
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
  (random, text) => {
    const lines = text.split('\n')
    lines[Math.floor(random() * lines.length)] = objectMemberLine(random)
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

function unownedLines(input: string, owned: readonly number[]): number[] {
  const seen = new Set(owned)
  return normalizeLines(input)
    .map((_, line) => line)
    .filter(line => !seen.has(line))
}

describe('robustness', () => {
  test(
    '2,000 mutated fixtures never throw, never return internal and give every line an owner',
    () => {
      const texts = listFixtures().map(fixture => fixture.text)
      expect(texts.length).toBeGreaterThan(0)
      const random = mulberry32(SEED)
      let parseMs = 0
      for (let index = 0; index < CASES; index++) {
        const input = mutate(random, pick(random, texts))
        const options = random() < 0.25 ? BASE_TYPES : {}
        const where = `seed ${String(SEED)}, case ${String(index)}`
        let traced: ReturnType<typeof parseItemTextTraced>
        try {
          const started = performance.now()
          traced = parseItemTextTraced(input, options)
          parseMs += performance.now() - started
        } catch (error) {
          throw new Error(`threw at ${where}`, { cause: error })
        }
        const { result, trace } = traced
        if (!acceptable(result)) {
          throw new Error(`internal at ${where}: ${JSON.stringify(result)}`)
        }
        expect(JSON.parse(JSON.stringify(result)), where).toEqual(result)
        if (result.ok) {
          const owned = trace.map(entry => entry.line)
          expect(unownedLines(input, owned), where).toEqual([])
          expect(new Set(owned).size, where).toBe(owned.length)
        }
      }
      expect(parseMs).toBeLessThan(PARSE_BUDGET_MS)
    },
    TEST_TIMEOUT_MS,
  )
})

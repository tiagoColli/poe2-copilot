export type ModStat = { id: string; min: number; max: number }

export type StatCondition = {
  min?: number | undefined
  max?: number | undefined
  negated?: boolean | undefined
}

export type StatVariant = {
  condition: StatCondition[]
  format: string[]
  index_handlers: string[][]
  string: string
}

export type StatTranslation = { ids: string[]; English: StatVariant[] }

export type StatValueHandler = {
  type: string
  multiplier?: number | undefined
  divisor?: number | undefined
  addend?: number | undefined
  precision?: number | undefined
  fixed?: boolean | undefined
}

export type RenderedMod = { text: string; missing: string[] }

export type Range = [number, number]

export type Handled = {
  range: Range
  precision: number | undefined
  fixed: boolean
}

const indexes = new WeakMap<
  readonly StatTranslation[],
  Map<string, StatTranslation>
>()

export function translationIndex(
  translations: readonly StatTranslation[],
): Map<string, StatTranslation> {
  const cached = indexes.get(translations)
  if (cached !== undefined) return cached
  const byKey = [...translations].sort((a, b) => {
    const left = a.ids.join(',')
    const right = b.ids.join(',')
    return left < right ? -1 : left > right ? 1 : 0
  })
  const index = new Map<string, StatTranslation>()
  for (const translation of byKey) {
    for (const id of translation.ids) {
      if (!index.has(id)) index.set(id, translation)
    }
  }
  indexes.set(translations, index)
  return index
}

function accepts(condition: StatCondition | undefined, value: number): boolean {
  if (condition?.min !== undefined && value < condition.min) return false
  if (condition?.max !== undefined && value > condition.max) return false
  return true
}

export function applyHandlers(
  range: Range,
  names: readonly string[],
  handlers: Readonly<Record<string, StatValueHandler>>,
  missing: Set<string>,
): Handled {
  let [lo, hi] = range
  let precision: number | undefined
  let fixed = false
  for (const name of names) {
    const handler = handlers[name]
    if (handler?.type === 'int') {
      const scale = (v: number) =>
        (v * (handler.multiplier ?? 1)) / (handler.divisor ?? 1) +
        (handler.addend ?? 0)
      lo = scale(lo)
      hi = scale(hi)
      if (handler.precision !== undefined) {
        precision = handler.precision
        fixed = handler.fixed ?? false
      }
    } else if (handler?.type !== 'noop') {
      missing.add(`handler ${name}`)
    }
  }
  return { range: [lo, hi], precision, fixed }
}

export function formatNumber(
  value: number,
  precision: number | undefined,
  fixed: boolean,
): string {
  const digits = precision ?? (Number.isInteger(value) ? 0 : 2)
  const text = value.toFixed(digits)
  if (fixed || !text.includes('.')) return text === '-0' ? '0' : text
  const trimmed = text.replace(/0+$/, '').replace(/\.$/, '')
  return trimmed === '-0' ? '0' : trimmed
}

function formatRange(handled: Handled, plus: boolean): string {
  const [lo, hi] = handled.range
  const low = formatNumber(lo, handled.precision, handled.fixed)
  const high = formatNumber(hi, handled.precision, handled.fixed)
  const text = low === high ? low : `(${low}-${high})`
  return plus && !text.startsWith('-') && !text.startsWith('(-')
    ? `+${text}`
    : text
}

function renderLine(
  translation: StatTranslation,
  values: Map<string, Range>,
  handlers: Readonly<Record<string, StatValueHandler>>,
  missing: Set<string>,
): string | undefined {
  const ranges = translation.ids.map((id): Range => values.get(id) ?? [0, 0])
  const variant = translation.English.find(candidate =>
    ranges.every(
      ([lo, hi], i) =>
        accepts(candidate.condition[i], hi) ||
        accepts(candidate.condition[i], lo),
    ),
  )
  if (variant === undefined) {
    missing.add(`variant ${translation.ids.join(',')}`)
    return undefined
  }
  let line = variant.string
  ranges.forEach((range, i) => {
    const format = variant.format[i] ?? '#'
    if (format === 'ignore') return
    const handled = applyHandlers(
      range,
      variant.index_handlers[i] ?? [],
      handlers,
      missing,
    )
    line = line.replaceAll(
      `{${String(i)}}`,
      formatRange(handled, format === '+#'),
    )
  })
  return line
}

export function renderMod(
  stats: readonly ModStat[],
  translations: readonly StatTranslation[],
  handlers: Readonly<Record<string, StatValueHandler>>,
): RenderedMod {
  const index = translationIndex(translations)
  const values = new Map<string, Range>()
  for (const stat of stats) {
    if (!values.has(stat.id)) values.set(stat.id, [stat.min, stat.max])
  }
  const consumed = new Set<string>()
  const missing = new Set<string>()
  const lines: string[] = []
  for (const stat of stats) {
    if (consumed.has(stat.id)) continue
    const translation = index.get(stat.id)
    if (translation === undefined) {
      consumed.add(stat.id)
      missing.add(`stat ${stat.id}`)
      continue
    }
    for (const id of translation.ids) consumed.add(id)
    const line = renderLine(translation, values, handlers, missing)
    if (line !== undefined && line !== '') lines.push(line)
  }
  return { text: lines.join('\n'), missing: [...missing] }
}

export function stripMarkup(text: string): string {
  return text.replace(
    /\[([^\]|]*)(?:\|([^\]]*))?\]/g,
    (_match, key: string, display?: string) => display ?? key,
  )
}

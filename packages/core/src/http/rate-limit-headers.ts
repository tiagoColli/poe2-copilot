export type RuleTuple = { hits: number; periodS: number; restrictS: number }

export type HeaderRule = { limits: RuleTuple[]; state?: RuleTuple[] }

export type RateLimitHeaders = {
  policy?: string
  rules: Record<string, HeaderRule>
}

export type ResponseHeaders = Readonly<
  Record<string, string | string[] | undefined>
>

const TUPLE = /^(\d+):(\d+):(\d+)$/

export function parseRuleTuples(value: string | undefined): RuleTuple[] {
  if (value === undefined) return []
  const tuples: RuleTuple[] = []
  for (const part of value.split(',')) {
    const match = TUPLE.exec(part.trim())
    if (match === null) continue
    tuples.push({
      hits: Number(match[1]),
      periodS: Number(match[2]),
      restrictS: Number(match[3]),
    })
  }
  return tuples
}

function header(headers: ResponseHeaders, name: string): string | undefined {
  const value = headers[name]
  if (Array.isArray(value)) return value.join(',')
  return value
}

export function parseRateLimitHeaders(
  headers: ResponseHeaders,
): RateLimitHeaders | undefined {
  const names = header(headers, 'x-rate-limit-rules')
  if (names === undefined || names.trim() === '') return undefined

  const rules: Record<string, HeaderRule> = {}
  for (const raw of names.split(',')) {
    const name = raw.trim().toLowerCase()
    if (name === '') continue
    const limits = parseRuleTuples(header(headers, `x-rate-limit-${name}`))
    if (limits.length === 0) continue
    const stateValue = header(headers, `x-rate-limit-${name}-state`)
    rules[name] =
      stateValue === undefined
        ? { limits }
        : { limits, state: parseRuleTuples(stateValue) }
  }

  const policy = header(headers, 'x-rate-limit-policy')?.trim()
  return policy === undefined || policy === '' ? { rules } : { policy, rules }
}

const DELAY_SECONDS = /^\d+$/

export function parseRetryAfter(
  value: string | undefined,
  nowMs: number,
): number | undefined {
  if (value === undefined) return undefined
  const text = value.trim()
  if (DELAY_SECONDS.test(text)) return Number(text) * 1000
  if (!/[a-z]/i.test(text)) return undefined
  const date = Date.parse(text)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, date - nowMs)
}

import type { CachedResponse } from '@poe2/core'
import { ZodError } from 'zod'

export type SourceIssue = { path: PropertyKey[]; message: string }

const MAX_ISSUES = 20
const ISSUES_IN_MESSAGE = 3
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

export function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '(root)'
  let text = ''
  for (const key of path) {
    if (typeof key === 'string' && IDENTIFIER.test(key)) {
      text += text === '' ? key : `.${key}`
    } else {
      text += `[${typeof key === 'string' ? JSON.stringify(key) : String(key)}]`
    }
  }
  return text
}

type SourceErrorFields = { source: string; endpoint: string; url: string }

export abstract class SourceError extends Error {
  abstract readonly code: string
  readonly source: string
  readonly endpoint: string
  /** Query values are redacted. A refused source has only its origin here. */
  readonly url: string

  constructor({ source, endpoint, url }: SourceErrorFields, message: string) {
    super(message)
    this.source = source
    this.endpoint = endpoint
    this.url = url
  }
}

/** A source that may not run on this server: `localOnly` on a hosted process. */
export class SourceRefusedError extends SourceError {
  override name = 'SourceRefusedError'
  readonly code = 'POE2_SOURCE_REFUSED'

  constructor(fields: SourceErrorFields) {
    super(
      fields,
      `${fields.source} is not available on this server: it runs only from a local install`,
    )
  }
}

export class SourceResponseError extends SourceError {
  override name = 'SourceResponseError'
  readonly code = 'POE2_SOURCE_RESPONSE'
  readonly status: number
  /** The first 1,024 bytes of the response body. Not enumerable, so it stays out of logs and JSON. */
  declare readonly body: string | undefined

  constructor(fields: SourceErrorFields & { status: number; body?: string }) {
    super(
      fields,
      `${fields.source} ${fields.endpoint}: HTTP ${String(fields.status)} for ${fields.url}`,
    )
    this.status = fields.status
    Object.defineProperty(this, 'body', {
      value: fields.body,
      enumerable: false,
    })
  }
}

export class SourceSchemaError extends SourceError {
  override name = 'SourceSchemaError'
  readonly code = 'POE2_SOURCE_SCHEMA'
  readonly fetchedAt: Date
  readonly cache: CachedResponse['cache']
  /** The first 20 issues. Paths and messages only, never response values. */
  readonly issues: SourceIssue[]
  readonly issueCount: number

  constructor(
    fields: SourceErrorFields & {
      fetchedAt: Date
      cache: CachedResponse['cache']
      issues: readonly SourceIssue[]
    },
  ) {
    const named = fields.issues
      .slice(0, ISSUES_IN_MESSAGE)
      .map(issue => `${formatIssuePath(issue.path)}: ${issue.message}`)
    const rest = fields.issues.length - named.length
    if (rest > 0) named.push(`${String(rest)} more`)
    super(
      fields,
      `${fields.source} ${fields.endpoint}: the response from ${fields.url} does not match its schema (${named.join('; ')})`,
    )
    this.fetchedAt = fields.fetchedAt
    this.cache = fields.cache
    this.issues = fields.issues
      .slice(0, MAX_ISSUES)
      .map(({ path, message }) => ({ path: [...path], message }))
    this.issueCount = fields.issues.length
  }
}

function messageOf(error: Error): string {
  const code = (error as { code?: unknown }).code
  return error.message || `${error.name} (${String(code)})`
}

export function errorText(error: unknown): string {
  if (error instanceof ZodError) {
    const issues = error.issues.map(
      issue => `${formatIssuePath(issue.path)}: ${issue.message}`,
    )
    return `invalid params (${issues.join('; ')})`
  }
  if (!(error instanceof Error)) return String(error)
  const text = messageOf(error)
  return error.cause instanceof Error
    ? `${text}: ${messageOf(error.cause)}`
    : text
}

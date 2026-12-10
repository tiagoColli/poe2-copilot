import { turnErrorSchema } from '@poe2/shapes'
import type { UIMessage } from 'ai'
import type { MessageRole } from '../schema/index.ts'

export type MessagePart = UIMessage['parts'][number]

export type PartsResult =
  { success: true; parts: MessagePart[] } | { success: false; message: string }

export class StoredPartsError extends Error {
  override name = 'StoredPartsError'
}

// The SDK is about 20 MB of memory. It loads here, on the first message that
// is read or written, so a tool that only uses the data layer never pays.
let sdk: Promise<typeof import('ai')> | undefined

function loadSdk(): Promise<typeof import('ai')> {
  sdk ??= import('ai')
  return sdk
}

const METADATA_KEYS = [
  'providerMetadata',
  'callProviderMetadata',
  'resultProviderMetadata',
] as const

function isMetadataKey(key: string): boolean {
  return (METADATA_KEYS as readonly string[]).includes(key)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function withoutReasoning(metadata: unknown): unknown {
  if (!isRecord(metadata)) return metadata
  const kept: Record<string, unknown> = {}
  for (const [provider, value] of Object.entries(metadata)) {
    if (!isRecord(value)) {
      kept[provider] = value
      continue
    }
    const rest = Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== 'reasoning_details'),
    )
    if (Object.keys(rest).length > 0) kept[provider] = rest
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

/**
 * The parts as they are stored: no `reasoning` parts and no
 * `reasoning_details` in any part's provider metadata. The model's reasoning
 * is not kept. The SDK has no helper for this.
 */
export function storableParts(parts: readonly unknown[]): unknown[] {
  const stored: unknown[] = []
  for (const part of parts) {
    if (isRecord(part) && part.type === 'reasoning') continue
    if (!isRecord(part)) {
      stored.push(part)
      continue
    }
    const copy: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(part)) {
      if (!isMetadataKey(key)) {
        copy[key] = value
        continue
      }
      const cleaned = withoutReasoning(value)
      if (cleaned !== undefined) copy[key] = cleaned
    }
    stored.push(copy)
  }
  return stored
}

/**
 * Checks one message's parts against the SDK's message parts, structure only
 * (no tools, so a changed tool schema does not invalidate old rows). The SDK
 * stops at the first bad part, so this is called once per message, never
 * once for a whole path.
 */
export async function validateParts(
  role: MessageRole,
  parts: unknown,
): Promise<PartsResult> {
  const { safeValidateUIMessages } = await loadSdk()
  const result = await safeValidateUIMessages({
    messages: [{ id: 'check', role, parts }],
  })
  if (!result.success) return { success: false, message: result.error.message }
  const validated = result.data[0]?.parts ?? []
  for (const part of validated) {
    if (part.type !== 'data-turn-error') continue
    const data = turnErrorSchema.safeParse((part as { data?: unknown }).data)
    if (!data.success) {
      return { success: false, message: 'a data-turn-error part is invalid' }
    }
  }
  return { success: true, parts: validated }
}

/** Strips what is not kept, validates, and throws `StoredPartsError` if the parts are bad. */
export async function checkedParts(
  role: MessageRole,
  parts: readonly unknown[],
): Promise<MessagePart[]> {
  const result = await validateParts(role, storableParts(parts))
  if (!result.success) throw new StoredPartsError(result.message)
  return result.parts
}

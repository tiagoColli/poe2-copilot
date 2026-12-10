type Part = { type: string; [key: string]: unknown }

function pastedText(part: Part): string | undefined {
  const data = part.data
  if (typeof data !== 'object' || data === null) return undefined
  const text = (data as { text?: unknown }).text
  return typeof text === 'string' ? text : undefined
}

/** What the user typed or pasted, rebuilt from the parts in their order. */
export function textOfParts(parts: readonly Part[]): string {
  let text = ''
  for (const part of parts) {
    if (part.type === 'text' && typeof part.text === 'string') text += part.text
    else if (part.type === 'data-pasted-item') text += pastedText(part) ?? ''
  }
  return text
}

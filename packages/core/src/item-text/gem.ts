import { readProperty } from './properties.ts'
import type { ItemProperty } from './types.ts'

// Example: `Level: 14`
const GEM_LEVEL = /^Level: (\d+)/
const NAME_VALUE = ': '

export type GemLine =
  | { readonly kind: 'tags'; readonly tags: readonly string[] }
  | { readonly kind: 'level'; readonly level: number }
  | { readonly kind: 'property'; readonly property: ItemProperty }

// Example: `Buff, Persistent, Trigger, Duration, Meta`
export function readGemLine(text: string): GemLine {
  if (!text.includes(NAME_VALUE)) {
    return {
      kind: 'tags',
      tags: text.split(', ').filter(tag => tag !== ''),
    }
  }
  const level = GEM_LEVEL.exec(text)?.[1]
  return level === undefined
    ? { kind: 'property', property: readProperty(text) }
    : { kind: 'level', level: Number(level) }
}

import type { ComponentType } from 'react'

export type CardProps<Output> = { output: Output; now: number }

export type CardEntry<Output = never> = {
  /** `safeParse` of the tool's output schema. */
  parse: (
    value: unknown,
  ) => { success: true; data: Output } | { success: false }
  Card: ComponentType<CardProps<Output>>
}

const cards = new Map<string, CardEntry>()

/** Adds the card for a tool; one entry, one file, one fixture. */
export function registerCard<Output>(
  tool: string,
  entry: CardEntry<Output>,
): void {
  cards.set(tool, entry as unknown as CardEntry)
}

export function cardFor(tool: string): CardEntry | undefined {
  return cards.get(tool)
}

export function registeredCards(): string[] {
  return [...cards.keys()]
}

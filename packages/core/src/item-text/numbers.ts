// Example: `1,043`, `7.59`, `1250`
export const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`

export function toNumber(text: string): number {
  return Number(text.replaceAll(',', ''))
}

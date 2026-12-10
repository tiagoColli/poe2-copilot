export const ERROR_CLIP = 300

/** Cuts `text` to at most `max` characters, marking the cut. */
export function clip(text: string, max: number = ERROR_CLIP): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

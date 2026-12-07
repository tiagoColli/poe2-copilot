// Example: `+57(41-60) to Accuracy Rating  \r` → `+57(41-60) to Accuracy Rating`
const LINE_BREAK = /\r\n|\r|\n/
const TRAILING_SPACE = /[ \t]+$/

export function normalizeLines(text: string): string[] {
  const lines = text
    .split(LINE_BREAK)
    .map(line => line.replace(TRAILING_SPACE, ''))
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

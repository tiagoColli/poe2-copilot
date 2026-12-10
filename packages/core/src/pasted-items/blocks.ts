const SEPARATOR = '--------'
const ADVANCED_HEADER = /^\{ .* \}$/

export interface ItemBlock {
  /** Offset of the first character in the original text. */
  readonly start: number
  /** Offset just past the last character, before its line break. */
  readonly end: number
  readonly raw: string
}

interface Line {
  readonly text: string
  readonly start: number
  readonly end: number
}

function linesOf(text: string): Line[] {
  const lines: Line[] = []
  const pattern = /\r\n|\r|\n/g
  let start = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    lines.push({
      text: text.slice(start, match.index),
      start,
      end: match.index,
    })
    start = match.index + match[0].length
  }
  lines.push({ text: text.slice(start), start, end: text.length })
  return lines
}

function isItemClass(line: Line): boolean {
  return line.text.trimStart().startsWith('Item Class:')
}

function isRarity(line: Line): boolean {
  return line.text.trimStart().startsWith('Rarity:')
}

function isBlank(line: Line): boolean {
  return line.text.trim() === ''
}

/** A block starts at `Item Class:`, or at a `Rarity:` line not right under one. */
function startsBlock(lines: readonly Line[], index: number): boolean {
  const line = lines[index]
  if (line === undefined) return false
  if (isItemClass(line)) return true
  if (!isRarity(line)) return false
  const above = lines[index - 1]
  return above === undefined || !isItemClass(above)
}

/**
 * The end line of the block that starts at `first`: the last separator before
 * the next block, then the lines after it up to the first blank line, then any
 * blank-line-separated paragraph that opens with an advanced modifier header.
 */
function endOfBlock(
  lines: readonly Line[],
  first: number,
  limit: number,
): number {
  let separator = -1
  for (let i = first; i < limit; i++) {
    if (lines[i]?.text.trim() === SEPARATOR) separator = i
  }
  let end = separator === -1 ? first : separator
  let i = end + 1
  const takeParagraph = (): void => {
    while (i < limit && lines[i] !== undefined && !isBlank(lines[i] as Line)) {
      end = i
      i++
    }
  }
  takeParagraph()
  for (;;) {
    let next = i
    while (next < limit && isBlank(lines[next] as Line)) next++
    const header = lines[next]
    if (
      next >= limit ||
      header === undefined ||
      !ADVANCED_HEADER.test(header.text.trim())
    )
      break
    i = next
    takeParagraph()
  }
  return end
}

/** Cuts every item block out of a message, by offsets into the original text. */
export function findItemBlocks(text: string): ItemBlock[] {
  const lines = linesOf(text)
  const blocks: ItemBlock[] = []
  let i = 0
  while (i < lines.length) {
    if (!startsBlock(lines, i)) {
      i++
      continue
    }
    let limit = i + 1
    while (limit < lines.length && !startsBlock(lines, limit)) limit++
    const endLine = endOfBlock(lines, i, limit)
    const first = lines[i] as Line
    const last = lines[endLine] as Line
    blocks.push({
      start: first.start,
      end: last.end,
      raw: text.slice(first.start, last.end),
    })
    i = endLine + 1
  }
  return blocks
}

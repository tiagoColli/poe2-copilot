// Example: `+57(41-60) to Accuracy Rating  \r` → `+57(41-60) to Accuracy Rating`
const LINE_BREAK = /\r\n|\r|\n/
const BYTE_ORDER_MARK = '﻿'

function isSpace(char: string | undefined): boolean {
  return char === ' ' || char === '\t'
}

function trimEnd(line: string): string {
  let end = line.length
  while (end > 0 && isSpace(line[end - 1])) end--
  return line.slice(0, end)
}

function indentOf(line: string): number {
  let width = 0
  while (isSpace(line[width])) width++
  return width
}

function commonIndent(lines: readonly string[]): number {
  const indents = lines.filter(line => line !== '').map(indentOf)
  return indents.length === 0 ? 0 : Math.min(...indents)
}

export function normalizeLines(text: string): string[] {
  const body = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text
  const lines = body.split(LINE_BREAK).map(trimEnd)
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  const indent = commonIndent(lines)
  return indent === 0 ? lines : lines.map(line => line.slice(indent))
}
